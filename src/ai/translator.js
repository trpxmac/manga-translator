/**
 * End-to-end single-panel translation orchestrator:
 * settings normalization + provider default model alignment -> glossary lookup ->
 * settingsHash + cache lookup (zero API calls on hit; single-panel invalidation
 * on bypassCache) -> dual-resolution resize -> Vision AI call -> deterministic
 * region filtering & Wuxia register guard -> guarded glossary merge -> cache save.
 */

import {
  DEFAULT_SETTINGS,
  computeSettingsHash,
} from '../shared/constants.js';
import { normalizeSettings } from '../shared/storage.js';
import {
  buildPanelCacheKey,
  deleteCachedPanel,
  findCachedPanelByDHash,
  getCachedPanel,
  normalizeChapterUrl,
  setCachedPanel,
} from '../shared/cache.js';
import {
  findMatchingGlossary,
  getGlossary,
  normalizeSeriesPrefix,
  upsertGlossaryEntries,
} from '../shared/glossary.js';
import { buildSystemPrompt, buildUserPrompt } from './prompts.js';
import { filterRegions, normalizeGlossaryUpdates } from './filters.js';
import { evaluatePreApiFilter } from './preFilter.js';
import { resolveRetranslatePreset } from './retranslatePresets.js';
import { resizeImageForApi, resizeImageSlicesForApi } from './resizer.js';
import { splitBatchRegionsToPanels, stitchPanelsForBatch } from './batcher.js';
import { snapRegionsToDetectedBubbles } from '../render/bubbleDetector.js';
import {
  PROVIDER_DEFAULT_MODELS,
  callVisionProvider,
  createAbortError,
} from './providers.js';

function resolveGlossaryArray(glossaryEntries) {
  if (Array.isArray(glossaryEntries)) {
    return glossaryEntries;
  }
  if (glossaryEntries && Array.isArray(glossaryEntries.entries)) {
    return glossaryEntries.entries;
  }
  return [];
}

function isHttpSeriesPrefix(prefix) {
  if (typeof prefix !== 'string' || !prefix) return false;
  try {
    const parsed = new URL(prefix);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin !== 'null'
    );
  } catch {
    return false;
  }
}

function estimateBase64ByteLength(base64) {
  const clean = String(base64 ?? '').trim();
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function clampNorm01k(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1000, Math.max(0, n));
}

function computeBoxIoU(boxA, boxB) {
  if (!Array.isArray(boxA) || !Array.isArray(boxB) || boxA.length !== 4 || boxB.length !== 4) {
    return 0;
  }
  const y0 = Math.max(boxA[0], boxB[0]);
  const x0 = Math.max(boxA[1], boxB[1]);
  const y1 = Math.min(boxA[2], boxB[2]);
  const x1 = Math.min(boxA[3], boxB[3]);
  const interW = Math.max(0, x1 - x0);
  const interH = Math.max(0, y1 - y0);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = Math.max(0, boxA[2] - boxA[0]) * Math.max(0, boxA[3] - boxA[1]);
  const areaB = Math.max(0, boxB[2] - boxB[0]) * Math.max(0, boxB[3] - boxB[1]);
  const unionArea = areaA + areaB - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function getRegionBox(region) {
  const box = region?.box ?? region?.box_2d;
  return Array.isArray(box) && box.length === 4 ? box : null;
}

function computeBoxArea(box) {
  if (!Array.isArray(box) || box.length !== 4) return 0;
  return Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
}

function computeBoxContainment(boxA, boxB) {
  if (!Array.isArray(boxA) || !Array.isArray(boxB) || boxA.length !== 4 || boxB.length !== 4) {
    return 0;
  }
  const y0 = Math.max(boxA[0], boxB[0]);
  const x0 = Math.max(boxA[1], boxB[1]);
  const y1 = Math.min(boxA[2], boxB[2]);
  const x1 = Math.min(boxA[3], boxB[3]);
  const interW = Math.max(0, x1 - x0);
  const interH = Math.max(0, y1 - y0);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const minArea = Math.min(computeBoxArea(boxA), computeBoxArea(boxB));
  return minArea > 0 ? interArea / minArea : 0;
}

function deduplicateOverlappingRegions(candidates) {
  const normalized = (Array.isArray(candidates) ? candidates : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      if (item.region && typeof item.region === 'object') {
        return {
          sliceIdx: Number.isInteger(item.sliceIdx) ? item.sliceIdx : 0,
          seamScore: Number.isFinite(item.seamScore) ? item.seamScore : 1000,
          region: item.region,
        };
      }
      return {
        sliceIdx: 0,
        seamScore: 1000,
        region: item,
      };
    })
    .filter(Boolean);

  const kept = [];
  for (const cand of normalized) {
    const candBox = getRegionBox(cand.region);
    const candType = String(cand.region?.type ?? '').trim().toLowerCase();
    let duplicateIdx = -1;

    if (candBox && candType !== 'sfx') {
      for (let i = 0; i < kept.length; i += 1) {
        const keptType = String(kept[i].region?.type ?? '').trim().toLowerCase();
        if (keptType === 'sfx') continue;
        const keptBox = getRegionBox(kept[i].region);
        if (!keptBox) continue;
        if (
          computeBoxIoU(keptBox, candBox) >= 0.4 ||
          computeBoxContainment(keptBox, candBox) >= 0.65
        ) {
          duplicateIdx = i;
          break;
        }
      }
    }

    if (duplicateIdx === -1) {
      kept.push(cand);
    } else {
      const prev = kept[duplicateIdx];
      const candLen = String(cand.region?.thaiText ?? '').trim().length;
      const prevLen = String(prev.region?.thaiText ?? '').trim().length;
      let shouldReplace = false;

      if (prev.sliceIdx !== cand.sliceIdx) {
        if (cand.seamScore !== prev.seamScore) {
          shouldReplace = cand.seamScore > prev.seamScore;
        } else {
          shouldReplace = candLen > prevLen;
        }
      } else if (candLen !== prevLen) {
        shouldReplace = candLen > prevLen;
      } else {
        shouldReplace = computeBoxArea(candBox) > computeBoxArea(getRegionBox(prev.region));
      }

      if (shouldReplace) {
        kept[duplicateIdx] = cand;
      }
    }
  }

  return kept.map((c) => c.region);
}

/**
 * Translates a single manga/manhwa panel with caching, dual-resolution resizing,
 * multi-provider Vision AI invocation, post-filtering, and glossary merging.
 */
export async function translatePanel({
  chapterUrl = '',
  panelKey = '',
  panelIndex,
  panelSrc = '',
  imageInput,
  panelBlobOrBuffer,
  settings = {},
  glossaryEntries,
  previousContext = '',
  signal,
  fetchFn,
  cacheStore,
  storageArea,
  seriesPrefix,
  resizeFn,
  bypassCache = false,
  retranslatePreset = '',
  customInstruction = '',
  dhash = '',
  dhashMaxDistance,
  skipPreFilter = false,
} = {}) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  // 1. Normalize settings & align provider-specific default model before hashing
  const normSettings = normalizeSettings(settings, DEFAULT_SETTINGS);
  const hasExplicitModel =
    typeof settings?.model === 'string' && settings.model.trim().length > 0;
  const effectiveModel = hasExplicitModel
    ? normSettings.model
    : PROVIDER_DEFAULT_MODELS[normSettings.provider] || normSettings.model;
  const effectiveSettings = {
    ...normSettings,
    model: effectiveModel,
  };

  // 2. Resolve seriesPrefix & active glossary
  const normChapterUrl = normalizeChapterUrl(chapterUrl);
  let resolvedSeriesPrefix = '';
  let matchedFromChapter = null;

  if (typeof seriesPrefix === 'string' && seriesPrefix.trim() !== '') {
    resolvedSeriesPrefix = normalizeSeriesPrefix(seriesPrefix);
  } else if (normChapterUrl) {
    matchedFromChapter = await findMatchingGlossary(normChapterUrl, storageArea);
    resolvedSeriesPrefix = matchedFromChapter.seriesPrefix;
  }

  let activeGlossary;
  if (glossaryEntries !== undefined) {
    activeGlossary = resolveGlossaryArray(glossaryEntries);
  } else if (typeof seriesPrefix === 'string' && seriesPrefix.trim() !== '') {
    activeGlossary = isHttpSeriesPrefix(resolvedSeriesPrefix)
      ? (await getGlossary(resolvedSeriesPrefix, storageArea)).entries
      : [];
  } else if (matchedFromChapter) {
    activeGlossary = matchedFromChapter.entries;
  } else {
    activeGlossary = [];
  }

  // 3. Deterministic settingsHash + cache lookup
  const settingsHash = computeSettingsHash(effectiveSettings, activeGlossary);
  const normPanelKey = String(panelKey ?? '').trim();
  const cacheKey =
    normChapterUrl && normPanelKey
      ? buildPanelCacheKey({
          chapterUrl: normChapterUrl,
          panelKey: normPanelKey,
          settingsHash,
        })
      : '';

  const normDHash = typeof dhash === 'string' ? dhash.trim().toLowerCase() : '';

  if (cacheKey) {
    if (bypassCache) {
      await deleteCachedPanel(cacheKey, cacheStore);
    } else {
      const cached = await getCachedPanel(cacheKey, cacheStore);
      if (cached) {
        return {
          regions: Array.isArray(cached.regions) ? cached.regions : [],
          glossaryUpdates: Array.isArray(cached.glossaryUpdates)
            ? cached.glossaryUpdates
            : [],
          fromCache: true,
          cacheHitType: 'url',
          apiImageMeta: cached.apiImageMeta ?? null,
          originalWidth: Number.isFinite(cached.originalWidth) ? cached.originalWidth : 0,
          originalHeight: Number.isFinite(cached.originalHeight) ? cached.originalHeight : 0,
          cacheKey,
          settingsHash,
          apiCallCount: 0,
          durationMs: 0,
          dhash: cached.dhash || normDHash,
        };
      }
    }
  }

  if (!bypassCache && effectiveSettings.dhashCache && normDHash) {
    const dhashMatch = await findCachedPanelByDHash(
      { dhash: normDHash, settingsHash, maxDistance: dhashMaxDistance },
      cacheStore,
    );
    if (dhashMatch?.record) {
      const matched = dhashMatch.record;
      const hitRegions = Array.isArray(matched.regions) ? matched.regions : [];
      const hitGlossary = Array.isArray(matched.glossaryUpdates) ? matched.glossaryUpdates : [];
      if (cacheKey) {
        await setCachedPanel(
          {
            key: cacheKey,
            chapterUrl: normChapterUrl,
            panelKey: normPanelKey,
            ...(Number.isFinite(panelIndex) ? { panelIndex } : {}),
            settingsHash,
            dhash: normDHash,
            regions: hitRegions,
            glossaryUpdates: hitGlossary,
            apiImageMeta: matched.apiImageMeta ?? null,
            originalWidth: Number.isFinite(matched.originalWidth) ? matched.originalWidth : 0,
            originalHeight: Number.isFinite(matched.originalHeight) ? matched.originalHeight : 0,
          },
          cacheStore,
        );
      }
      return {
        regions: hitRegions,
        glossaryUpdates: hitGlossary,
        fromCache: true,
        cacheHitType: 'dhash',
        dhashDistance: dhashMatch.distance,
        apiImageMeta: matched.apiImageMeta ?? null,
        originalWidth: Number.isFinite(matched.originalWidth) ? matched.originalWidth : 0,
        originalHeight: Number.isFinite(matched.originalHeight) ? matched.originalHeight : 0,
        cacheKey,
        settingsHash,
        apiCallCount: 0,
        durationMs: 0,
        dhash: normDHash,
      };
    }
  }

  if (!bypassCache && !skipPreFilter && effectiveSettings.preApiFilter && panelSrc) {
    const preCheck = evaluatePreApiFilter({ src: panelSrc });
    if (preCheck.skip) {
      return {
        regions: [],
        glossaryUpdates: [],
        fromCache: false,
        skippedByPreFilter: true,
        skippedReason: preCheck.reason,
        apiImageMeta: null,
        originalWidth: 0,
        originalHeight: 0,
        cacheKey,
        settingsHash,
        apiCallCount: 0,
        durationMs: 0,
        dhash: normDHash,
      };
    }
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  // 4. Resolve targeted re-translate preset overrides (without invalidating canonical settingsHash)
  const preset = resolveRetranslatePreset(retranslatePreset, effectiveSettings);
  const callSettings = {
    ...effectiveSettings,
    ...(preset.modelOverride ? { model: preset.modelOverride } : {}),
    ...(preset.skipSfxOverride !== null ? { skipSfx: preset.skipSfxOverride } : {}),
    ...(preset.enhanceApiImageOverride !== null
      ? { enhanceApiImage: preset.enhanceApiImageOverride }
      : {}),
    ...(preset.advancedLocalDetectorOverride !== null
      ? { advancedLocalDetector: preset.advancedLocalDetectorOverride }
      : {}),
    ...(preset.sliceTallPanelsOverride !== null
      ? { sliceTallPanels: preset.sliceTallPanelsOverride }
      : {}),
  };
  const effectiveCustomInstruction = [
    preset.instruction,
    typeof customInstruction === 'string' ? customInstruction.trim() : '',
  ]
    .filter(Boolean)
    .join('\n');

  // 5. Dual-resolution resize (keep full-res original untouched)
  const rawImage = imageInput ?? panelBlobOrBuffer;
  if (!rawImage) {
    throw new TypeError('translatePanel requires imageInput or panelBlobOrBuffer');
  }

  const systemPrompt = buildSystemPrompt({
    styleMode: callSettings.styleMode,
    skipSfx: callSettings.skipSfx,
    glossaryEntries: activeGlossary,
  });
  const userPrompt = buildUserPrompt({
    glossaryEntries: activeGlossary,
    previousContext,
    styleMode: callSettings.styleMode,
    skipSfx: callSettings.skipSfx,
    customInstruction: effectiveCustomInstruction,
  });

  const useAdvancedDetector = Boolean(callSettings.advancedLocalDetector);
  const useBubbleSoM =
    useAdvancedDetector || /lite/i.test(String(callSettings.model || ''));
  const shouldSliceTall = Boolean(callSettings.sliceTallPanels) || useBubbleSoM;
  const startTime = Date.now();
  let apiCallCount = 0;

  let apiImageMeta;
  let origWidth;
  let origHeight;
  let rawRegions;
  let rawGlossaryUpdates;

  if (shouldSliceTall && !resizeFn) {
    const sliced = await resizeImageSlicesForApi(rawImage, {
      maxWidth: callSettings.maxApiWidth,
      quality: callSettings.jpegQuality,
      detectBubbles: useBubbleSoM,
      enhanceForOcr: Boolean(callSettings.enhanceApiImage),
      advancedLocalDetector: useAdvancedDetector,
    });
    origWidth = sliced.origWidth;
    origHeight = sliced.origHeight;

    if (signal?.aborted) {
      throw createAbortError();
    }

    if (sliced.slices.length <= 1) {
      const onlySlice = sliced.slices[0];
      apiImageMeta = {
        width: onlySlice.width,
        height: onlySlice.height,
        mimeType: onlySlice.mimeType || 'image/jpeg',
        byteLength: estimateBase64ByteLength(onlySlice.base64),
      };
      const slicePrompt =
        onlySlice.detectedBubbles?.length > 0
          ? buildUserPrompt({
              glossaryEntries: activeGlossary,
              previousContext,
              styleMode: callSettings.styleMode,
              skipSfx: callSettings.skipSfx,
              detectedBubbles: onlySlice.detectedBubbles,
              customInstruction: effectiveCustomInstruction,
            })
          : userPrompt;
      apiCallCount += 1;
      const providerResult = await callVisionProvider({
        provider: callSettings.provider,
        settings: callSettings,
        base64Jpeg: onlySlice.base64,
        mimeType: apiImageMeta.mimeType,
        systemPrompt,
        userPrompt: slicePrompt,
        signal,
        fetchFn,
      });
      const snappedSingle =
        onlySlice.detectedBubbles?.length > 0
          ? snapRegionsToDetectedBubbles(providerResult.regions, onlySlice.detectedBubbles)
          : providerResult.regions;
      rawRegions = deduplicateOverlappingRegions(snappedSingle);
      rawGlossaryUpdates = providerResult.glossaryUpdates;
    } else {
      const mappedCandidates = [];
      const collectedGlossary = [];
      let totalBytes = 0;
      let totalHeight = 0;

      for (let sliceIdx = 0; sliceIdx < sliced.slices.length; sliceIdx += 1) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        const slice = sliced.slices[sliceIdx];
        totalBytes += estimateBase64ByteLength(slice.base64);
        totalHeight += slice.height;

        const slicePrompt =
          slice.detectedBubbles?.length > 0
            ? buildUserPrompt({
                glossaryEntries: activeGlossary,
                previousContext,
                styleMode: callSettings.styleMode,
                skipSfx: callSettings.skipSfx,
                detectedBubbles: slice.detectedBubbles,
                customInstruction: effectiveCustomInstruction,
              })
            : userPrompt;

        apiCallCount += 1;
        const sliceRes = await callVisionProvider({
          provider: callSettings.provider,
          settings: callSettings,
          base64Jpeg: slice.base64,
          mimeType: slice.mimeType || 'image/jpeg',
          systemPrompt,
          userPrompt: slicePrompt,
          signal,
          fetchFn,
        });

        if (Array.isArray(sliceRes.glossaryUpdates)) {
          collectedGlossary.push(...sliceRes.glossaryUpdates);
        }

        const sliceSpan = Math.max(1, slice.yEnd - slice.yStart);
        const isFirst = sliceIdx === 0;
        const isLast = sliceIdx === sliced.slices.length - 1;
        const snappedRegions =
          slice.detectedBubbles?.length > 0
            ? snapRegionsToDetectedBubbles(sliceRes.regions, slice.detectedBubbles)
            : sliceRes.regions;

        for (const region of Array.isArray(snappedRegions) ? snappedRegions : []) {
          const rawBox = region?.box ?? region?.box_2d;
          if (!region || !Array.isArray(rawBox) || rawBox.length !== 4) continue;
          const sYmin = clampNorm01k(rawBox[0]);
          const sXmin = clampNorm01k(rawBox[1]);
          const sYmax = clampNorm01k(rawBox[2]);
          const sXmax = clampNorm01k(rawBox[3]);
          if (sYmax <= sYmin || sXmax <= sXmin) continue;

          const absY0 = slice.yStart + (sYmin / 1000) * sliceSpan;
          const absY1 = slice.yStart + (sYmax / 1000) * sliceSpan;
          const fullYmin = Math.max(0, Math.min(1000, Math.round((absY0 / origHeight) * 1000)));
          const fullYmax = Math.max(0, Math.min(1000, Math.round((absY1 / origHeight) * 1000)));
          if (fullYmax <= fullYmin) continue;

          const sMidY = (sYmin + sYmax) / 2;
          const distTop = isFirst ? 1000 : sMidY;
          const distBottom = isLast ? 1000 : 1000 - sMidY;
          const seamScore = Math.min(distTop, distBottom);

          mappedCandidates.push({
            sliceIdx,
            seamScore,
            region: {
              ...region,
              box: [fullYmin, Math.round(sXmin), fullYmax, Math.round(sXmax)],
            },
          });
        }
      }

      apiImageMeta = {
        width: sliced.slices[0].width,
        height: totalHeight,
        mimeType: 'image/jpeg',
        byteLength: totalBytes,
      };
      rawRegions = deduplicateOverlappingRegions(mappedCandidates);
      rawGlossaryUpdates = collectedGlossary;
    }
  } else {
    const doResize = resizeFn ?? resizeImageForApi;
    const resized = await doResize(rawImage, {
      maxWidth: callSettings.maxApiWidth,
      quality: callSettings.jpegQuality,
      enhanceForOcr: Boolean(callSettings.enhanceApiImage),
    });
    origWidth = resized.origWidth;
    origHeight = resized.origHeight;
    apiImageMeta = {
      width: resized.width,
      height: resized.height,
      mimeType: resized.mimeType || 'image/jpeg',
      byteLength: estimateBase64ByteLength(resized.base64),
    };

    if (signal?.aborted) {
      throw createAbortError();
    }

    apiCallCount += 1;
    const providerResult = await callVisionProvider({
      provider: callSettings.provider,
      settings: callSettings,
      base64Jpeg: resized.base64,
      mimeType: apiImageMeta.mimeType,
      systemPrompt,
      userPrompt,
      signal,
      fetchFn,
    });
    rawRegions = deduplicateOverlappingRegions(providerResult.regions);
    rawGlossaryUpdates = providerResult.glossaryUpdates;
  }

  // 6. Post-filtering & Wuxia register enforcement
  const regions = filterRegions(rawRegions, {
    skipSfx: callSettings.skipSfx,
    styleMode: callSettings.styleMode,
  });
  const glossaryUpdates = normalizeGlossaryUpdates(rawGlossaryUpdates);
  const durationMs = Math.max(1, Date.now() - startTime);

  if (signal?.aborted) {
    throw createAbortError();
  }

  // 7. Merge newly discovered glossary entries without overwriting manual user edits
  if (isHttpSeriesPrefix(resolvedSeriesPrefix) && glossaryUpdates.length > 0) {
    await upsertGlossaryEntries(
      resolvedSeriesPrefix,
      glossaryUpdates,
      storageArea,
      { overwrite: false },
    );
  }

  // 8. Persist translated panel to cache
  if (cacheKey) {
    await setCachedPanel(
      {
        key: cacheKey,
        chapterUrl: normChapterUrl,
        panelKey: normPanelKey,
        ...(Number.isFinite(panelIndex) ? { panelIndex } : {}),
        settingsHash,
        dhash: normDHash,
        regions,
        glossaryUpdates,
        apiImageMeta,
        originalWidth: origWidth,
        originalHeight: origHeight,
      },
      cacheStore,
    );
  }

  return {
    regions,
    glossaryUpdates,
    fromCache: false,
    apiImageMeta,
    originalWidth: origWidth,
    originalHeight: origHeight,
    cacheKey,
    settingsHash,
    apiCallCount,
    durationMs,
    dhash: normDHash,
    usedModel: callSettings.model,
    appliedPreset: preset.id,
  };
}

/**
 * Translates 2-3 contiguous short panels in a single Vision AI API request
 * via vertical stitching, then unmaps and caches each panel individually.
 */
export async function translatePanelBatch({
  chapterUrl = '',
  items = [],
  settings = {},
  glossaryEntries,
  previousContext = '',
  signal,
  fetchFn,
  cacheStore,
  storageArea,
  seriesPrefix,
  batchOptions = {},
  stitchFn,
  bypassCache = false,
  maxCacheBytes,
} = {}) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const normSettings = normalizeSettings(settings, DEFAULT_SETTINGS);
  const hasExplicitModel =
    typeof settings?.model === 'string' && settings.model.trim().length > 0;
  const effectiveModel = hasExplicitModel
    ? normSettings.model
    : PROVIDER_DEFAULT_MODELS[normSettings.provider] || normSettings.model;
  const effectiveSettings = {
    ...normSettings,
    model: effectiveModel,
  };

  const normChapterUrl = normalizeChapterUrl(chapterUrl);
  let resolvedSeriesPrefix = '';
  let matchedFromChapter = null;

  if (typeof seriesPrefix === 'string' && seriesPrefix.trim() !== '') {
    resolvedSeriesPrefix = normalizeSeriesPrefix(seriesPrefix);
  } else if (normChapterUrl) {
    matchedFromChapter = await findMatchingGlossary(normChapterUrl, storageArea);
    resolvedSeriesPrefix = matchedFromChapter.seriesPrefix;
  }

  let activeGlossary;
  if (glossaryEntries !== undefined) {
    activeGlossary = resolveGlossaryArray(glossaryEntries);
  } else if (typeof seriesPrefix === 'string' && seriesPrefix.trim() !== '') {
    activeGlossary = isHttpSeriesPrefix(resolvedSeriesPrefix)
      ? (await getGlossary(resolvedSeriesPrefix, storageArea)).entries
      : [];
  } else if (matchedFromChapter) {
    activeGlossary = matchedFromChapter.entries;
  } else {
    activeGlossary = [];
  }

  const settingsHash = computeSettingsHash(effectiveSettings, activeGlossary);
  const results = new Array(items.length);
  const uncachedPositions = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i] || {};
    const normPanelKey = String(item.panelKey ?? '').trim();
    const cacheKey =
      normChapterUrl && normPanelKey
        ? buildPanelCacheKey({
            chapterUrl: normChapterUrl,
            panelKey: normPanelKey,
            settingsHash,
          })
        : '';

    if (cacheKey) {
      if (bypassCache) {
        await deleteCachedPanel(cacheKey, cacheStore);
      } else {
        const cached = await getCachedPanel(cacheKey, cacheStore);
        if (cached) {
          results[i] = {
            panelIndex: item.panelIndex,
            panelKey: normPanelKey,
            regions: Array.isArray(cached.regions) ? cached.regions : [],
            glossaryUpdates: Array.isArray(cached.glossaryUpdates)
              ? cached.glossaryUpdates
              : [],
            fromCache: true,
            apiImageMeta: cached.apiImageMeta ?? null,
            originalWidth: Number.isFinite(cached.originalWidth) ? cached.originalWidth : 0,
            originalHeight: Number.isFinite(cached.originalHeight) ? cached.originalHeight : 0,
            cacheKey,
            settingsHash,
          };
          continue;
        }
      }
    }

    uncachedPositions.push({ pos: i, item, normPanelKey, cacheKey });
  }

  if (uncachedPositions.length === 0) {
    return results;
  }

  if (uncachedPositions.length === 1) {
    const single = uncachedPositions[0];
    const singleRes = await translatePanel({
      chapterUrl: normChapterUrl,
      panelKey: single.normPanelKey,
      panelIndex: single.item.panelIndex,
      imageInput: single.item.imageInput ?? single.item.panelBlobOrBuffer,
      settings: effectiveSettings,
      glossaryEntries: activeGlossary,
      previousContext,
      signal,
      fetchFn,
      cacheStore,
      storageArea,
      seriesPrefix: resolvedSeriesPrefix,
      bypassCache,
    });
    results[single.pos] = {
      panelIndex: single.item.panelIndex,
      panelKey: single.normPanelKey,
      ...singleRes,
    };
    return results;
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  const doStitch = stitchFn ?? stitchPanelsForBatch;
  const useAdvancedDetector = Boolean(effectiveSettings.advancedLocalDetector);
  const useBubbleSoM =
    useAdvancedDetector || /lite/i.test(String(effectiveSettings.model || ''));
  const stitchInputs = uncachedPositions.map(({ pos, item }) => ({
    panelIndex: Number.isInteger(item.panelIndex) ? item.panelIndex : pos,
    imageInput: item.imageInput ?? item.panelBlobOrBuffer,
  }));

  const batchStartTime = Date.now();
  const stitched = await doStitch(stitchInputs, {
    maxWidth: effectiveSettings.maxApiWidth,
    quality: effectiveSettings.jpegQuality,
    detectBubbles: useBubbleSoM,
    enhanceForOcr: Boolean(effectiveSettings.enhanceApiImage),
    advancedLocalDetector: useAdvancedDetector,
    ...batchOptions,
  });

  if (signal?.aborted) {
    throw createAbortError();
  }

  const apiImageMeta = {
    width: stitched.width,
    height: stitched.height,
    mimeType: stitched.mimeType || 'image/jpeg',
    byteLength: estimateBase64ByteLength(stitched.base64),
  };

  const systemPrompt = buildSystemPrompt({
    styleMode: effectiveSettings.styleMode,
    skipSfx: effectiveSettings.skipSfx,
    glossaryEntries: activeGlossary,
  });
  const userPrompt = buildUserPrompt({
    glossaryEntries: activeGlossary,
    previousContext,
    styleMode: effectiveSettings.styleMode,
    skipSfx: effectiveSettings.skipSfx,
    ...(stitched.detectedBubbles?.length > 0
      ? { detectedBubbles: stitched.detectedBubbles }
      : {}),
  });

  const providerResult = await callVisionProvider({
    provider: effectiveSettings.provider,
    settings: effectiveSettings,
    base64Jpeg: stitched.base64,
    mimeType: apiImageMeta.mimeType,
    systemPrompt,
    userPrompt,
    signal,
    fetchFn,
  });

  if (signal?.aborted) {
    throw createAbortError();
  }

  const snapped =
    stitched.detectedBubbles?.length > 0
      ? snapRegionsToDetectedBubbles(providerResult.regions, stitched.detectedBubbles)
      : providerResult.regions;
  const deduped = deduplicateOverlappingRegions(snapped);
  const perPanelRegionsMap = splitBatchRegionsToPanels(deduped, stitched);
  const glossaryUpdates = normalizeGlossaryUpdates(providerResult.glossaryUpdates);

  if (isHttpSeriesPrefix(resolvedSeriesPrefix) && glossaryUpdates.length > 0) {
    await upsertGlossaryEntries(
      resolvedSeriesPrefix,
      glossaryUpdates,
      storageArea,
      { overwrite: false },
    );
  }

  const segmentByIndex = new Map(
    (stitched.segments || []).map((seg) => [seg.panelIndex, seg]),
  );

  const batchDurationMs = Math.max(1, Date.now() - batchStartTime);

  for (const entry of uncachedPositions) {
    const idxKey = Number.isInteger(entry.item.panelIndex) ? entry.item.panelIndex : entry.pos;
    const rawPanelRegions = perPanelRegionsMap.get(idxKey) || [];
    const regions = filterRegions(rawPanelRegions, {
      skipSfx: effectiveSettings.skipSfx,
      styleMode: effectiveSettings.styleMode,
    });
    const seg = segmentByIndex.get(idxKey);
    const origWidth = Number(seg?.origWidth || 0);
    const origHeight = Number(seg?.origHeight || 0);
    const itemDHash = typeof entry.item.dhash === 'string' ? entry.item.dhash.trim().toLowerCase() : '';

    if (entry.cacheKey) {
      await setCachedPanel(
        {
          key: entry.cacheKey,
          chapterUrl: normChapterUrl,
          panelKey: entry.normPanelKey,
          ...(Number.isFinite(entry.item.panelIndex) ? { panelIndex: entry.item.panelIndex } : {}),
          settingsHash,
          dhash: itemDHash,
          regions,
          glossaryUpdates,
          apiImageMeta,
          originalWidth: origWidth,
          originalHeight: origHeight,
        },
        cacheStore,
        { ...(Number.isFinite(maxCacheBytes) ? { maxCacheBytes } : {}) },
      );
    }

    results[entry.pos] = {
      panelIndex: entry.item.panelIndex,
      panelKey: entry.normPanelKey,
      regions,
      glossaryUpdates,
      fromCache: false,
      apiImageMeta,
      originalWidth: origWidth,
      originalHeight: origHeight,
      cacheKey: entry.cacheKey,
      settingsHash,
      apiCallCount: 1,
      durationMs: batchDurationMs,
      dhash: itemDHash,
    };
  }

  return results;
}
