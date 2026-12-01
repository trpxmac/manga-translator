/**
 * Pure-JS Speech-Bubble Detector & Set-of-Mark (SoM) Snapper.
 *
 * Locates bright enclosed speech bubbles containing dark interior text strokes,
 * draws numbered `[1]`, `[2]`, ... guides onto temporary API-bound JPEG slices
 * (never mutating full-res originals), and snaps Vision AI regions back to the
 * exact detected speech-bubble boxes so lightweight free models never drift.
 */

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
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

function sortReadingOrder(items, getBox) {
  return [...items].sort((a, b) => {
    const ba = getBox(a);
    const bb = getBox(b);
    const cyA = (ba[0] + ba[2]) * 0.5;
    const cyB = (bb[0] + bb[2]) * 0.5;
    if (Math.abs(cyA - cyB) <= 40) {
      return ba[1] - bb[1] || ba[0] - bb[0];
    }
    return ba[0] - bb[0] || ba[1] - bb[1];
  });
}

/**
 * Detects bright enclosed speech bubbles containing dark text strokes inside
 * an RGBA pixel buffer and returns up to `maxBubbles` numbered normalized boxes.
 *
 * @param {Uint8ClampedArray | Uint8Array} rgbaData
 * @param {number} width
 * @param {number} height
 * @param {{ maxWorkWidth?: number, maxBubbles?: number }} [options]
 * @returns {Array<{ id: number, box: [number, number, number, number] }>}
 */
export function detectSpeechBubbles(rgbaData, width, height, options = {}) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const maxWorkWidth = Math.max(80, Math.round(options.maxWorkWidth ?? 320));
  const maxBubbles = Math.max(1, Math.round(options.maxBubbles ?? 20));

  const scale = width > maxWorkWidth ? maxWorkWidth / width : 1;
  const workW = Math.max(1, Math.round(width * scale));
  const workH = Math.max(1, Math.round(height * scale));
  const totalPixels = workW * workH;

  const isLightBg = new Uint8Array(totalPixels);
  const isDarkInk = new Uint8Array(totalPixels);

  for (let wy = 0; wy < workH; wy += 1) {
    const wRowOffset = wy * workW;
    if (scale < 1) {
      const sy0 = Math.floor(wy / scale);
      const sy1 = Math.min(height, Math.max(sy0 + 1, Math.ceil((wy + 1) / scale)));
      const stepY = Math.max(1, Math.floor((sy1 - sy0) / 3));
      for (let wx = 0; wx < workW; wx += 1) {
        const sx0 = Math.floor(wx / scale);
        const sx1 = Math.min(width, Math.max(sx0 + 1, Math.ceil((wx + 1) / scale)));
        const stepX = Math.max(1, Math.floor((sx1 - sx0) / 3));

        let hasDark = false;
        let allLight = true;
        for (let sy = sy0; sy < sy1 && !hasDark; sy += stepY) {
          const rowOffset = sy * width;
          for (let sx = sx0; sx < sx1; sx += stepX) {
            const idx = (rowOffset + sx) * 4;
            const r = rgbaData[idx];
            const g = rgbaData[idx + 1];
            const b = rgbaData[idx + 2];
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            if (lum <= 150) {
              hasDark = true;
              allLight = false;
              break;
            }
            if (lum < 220 || sat > 28) {
              allLight = false;
            }
          }
        }

        const wIdx = wRowOffset + wx;
        if (hasDark) {
          isDarkInk[wIdx] = 1;
        } else if (allLight) {
          isLightBg[wIdx] = 1;
        }
      }
    } else {
      const sy = Math.min(height - 1, Math.floor((wy + 0.5) / scale));
      const rowOffset = sy * width;
      for (let wx = 0; wx < workW; wx += 1) {
        const sx = Math.min(width - 1, Math.floor((wx + 0.5) / scale));
        const idx = (rowOffset + sx) * 4;
        const r = rgbaData[idx];
        const g = rgbaData[idx + 1];
        const b = rgbaData[idx + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const wIdx = wRowOffset + wx;
        if (lum >= 220 && sat <= 28) {
          isLightBg[wIdx] = 1;
        } else if (lum <= 150) {
          isDarkInk[wIdx] = 1;
        }
      }
    }
  }

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const rowMinX = new Int32Array(workH);
  const rowMaxX = new Int32Array(workH);
  const colMinY = new Int32Array(workW);
  const colMaxY = new Int32Array(workW);

  const rawBubbles = [];

  for (let startIdx = 0; startIdx < totalPixels; startIdx += 1) {
    if (!isLightBg[startIdx] || visited[startIdx]) continue;

    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = startIdx;
    visited[startIdx] = 1;

    let minX = workW;
    let maxX = -1;
    let minY = workH;
    let maxY = -1;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const cx = cur % workW;
      const cy = (cur - cx) / workW;

      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      if (cx > 0) {
        const left = cur - 1;
        if (isLightBg[left] && !visited[left]) {
          visited[left] = 1;
          queue[qTail++] = left;
        }
      }
      if (cx + 1 < workW) {
        const right = cur + 1;
        if (isLightBg[right] && !visited[right]) {
          visited[right] = 1;
          queue[qTail++] = right;
        }
      }
      if (cy > 0) {
        const up = cur - workW;
        if (isLightBg[up] && !visited[up]) {
          visited[up] = 1;
          queue[qTail++] = up;
        }
      }
      if (cy + 1 < workH) {
        const down = cur + workW;
        if (isLightBg[down] && !visited[down]) {
          visited[down] = 1;
          queue[qTail++] = down;
        }
      }
    }

    const pixelCount = qTail;
    const compW = maxX - minX + 1;
    const compH = maxY - minY + 1;

    if (pixelCount < 160 || compW < 26 || compH < 16) continue;
    if (compW >= workW * 0.94 && (minX === 0 || maxX === workW - 1)) continue;

    for (let y = minY; y <= maxY; y += 1) {
      rowMinX[y] = workW;
      rowMaxX[y] = -1;
    }
    for (let x = minX; x <= maxX; x += 1) {
      colMinY[x] = workH;
      colMaxY[x] = -1;
    }

    for (let i = 0; i < pixelCount; i += 1) {
      const p = queue[i];
      const px = p % workW;
      const py = (p - px) / workW;
      if (px < rowMinX[py]) rowMinX[py] = px;
      if (px > rowMaxX[py]) rowMaxX[py] = px;
      if (py < colMinY[px]) colMinY[px] = py;
      if (py > colMaxY[px]) colMaxY[px] = py;
    }

    let inkPixels = 0;
    let tMinX = workW;
    let tMaxX = -1;
    let tMinY = workH;
    let tMaxY = -1;
    const inkMask = new Uint8Array(compW * compH);

    for (let py = minY + 3; py <= maxY - 3; py += 1) {
      const leftBound = rowMinX[py] + 2;
      const rightBound = rowMaxX[py] - 2;
      if (rightBound <= leftBound) continue;
      const rowOff = py * workW;
      const localRowOff = (py - minY) * compW;
      for (let px = leftBound + 1; px < rightBound; px += 1) {
        if (!isDarkInk[rowOff + px]) continue;
        if (py <= colMinY[px] + 2 || py >= colMaxY[px] - 2) continue;

        inkMask[localRowOff + (px - minX)] = 1;
        inkPixels += 1;
        if (px < tMinX) tMinX = px;
        if (px > tMaxX) tMaxX = px;
        if (py < tMinY) tMinY = py;
        if (py > tMaxY) tMaxY = py;
      }
    }

    if (inkPixels < 14) continue;
    const textW = tMaxX - tMinX + 1;
    const textH = tMaxY - tMinY + 1;
    const inkRatio = inkPixels / pixelCount;
    if (textW < 8 || textH < 5 || inkRatio < 0.002 || inkRatio > 0.78) continue;

    // Separable dilation bridges normal word/line gaps while keeping distinct lobes separate
    const compLen = compW * compH;
    const hMask = new Uint8Array(compLen);
    const dilatedMask = new Uint8Array(compLen);
    const rx = 7;
    const ry = 7;

    for (let ly = 0; ly < compH; ly += 1) {
      const rOff = ly * compW;
      let count = 0;
      const initEnd = Math.min(compW, rx);
      for (let k = 0; k < initEnd; k += 1) {
        count += inkMask[rOff + k];
      }
      for (let lx = 0; lx < compW; lx += 1) {
        if (lx + rx < compW) count += inkMask[rOff + lx + rx];
        if (count > 0) hMask[rOff + lx] = 1;
        if (lx - rx >= 0) count -= inkMask[rOff + lx - rx];
      }
    }

    for (let lx = 0; lx < compW; lx += 1) {
      let count = 0;
      const initEnd = Math.min(compH, ry);
      for (let k = 0; k < initEnd; k += 1) {
        count += hMask[k * compW + lx];
      }
      for (let ly = 0; ly < compH; ly += 1) {
        if (ly + ry < compH) count += hMask[(ly + ry) * compW + lx];
        if (count > 0) dilatedMask[ly * compW + lx] = 1;
        if (ly - ry >= 0) count -= hMask[(ly - ry) * compW + lx];
      }
    }

    const cVisited = new Uint8Array(compLen);
    const cQueue = new Int32Array(compLen);
    const padX = 5;
    const padY = 4;

    for (let cStart = 0; cStart < compLen; cStart += 1) {
      if (!dilatedMask[cStart] || cVisited[cStart]) continue;

      let cHead = 0;
      let cTail = 0;
      cQueue[cTail++] = cStart;
      cVisited[cStart] = 1;

      let cInkPixels = 0;
      let cMinX = workW;
      let cMinXY = minY;
      let cMaxX = -1;
      let cMaxXY = minY;
      let cMinY = workH;
      let cMinYX = minX;
      let cMaxY = -1;
      let cMaxYX = minX;

      while (cHead < cTail) {
        const cur = cQueue[cHead++];
        const lx = cur % compW;
        const ly = (cur - lx) / compW;

        if (inkMask[cur]) {
          const px = minX + lx;
          const py = minY + ly;
          cInkPixels += 1;
          if (px < cMinX) {
            cMinX = px;
            cMinXY = py;
          }
          if (px > cMaxX) {
            cMaxX = px;
            cMaxXY = py;
          }
          if (py < cMinY) {
            cMinY = py;
            cMinYX = px;
          }
          if (py > cMaxY) {
            cMaxY = py;
            cMaxYX = px;
          }
        }

        if (lx > 0) {
          const left = cur - 1;
          if (dilatedMask[left] && !cVisited[left]) {
            cVisited[left] = 1;
            cQueue[cTail++] = left;
          }
        }
        if (lx + 1 < compW) {
          const right = cur + 1;
          if (dilatedMask[right] && !cVisited[right]) {
            cVisited[right] = 1;
            cQueue[cTail++] = right;
          }
        }
        if (ly > 0) {
          const up = cur - compW;
          if (dilatedMask[up] && !cVisited[up]) {
            cVisited[up] = 1;
            cQueue[cTail++] = up;
          }
        }
        if (ly + 1 < compH) {
          const down = cur + compW;
          if (dilatedMask[down] && !cVisited[down]) {
            cVisited[down] = 1;
            cQueue[cTail++] = down;
          }
        }
      }

      if (cInkPixels < 14 || cMaxX - cMinX + 1 < 8 || cMaxY - cMinY + 1 < 5) continue;

      const leftLimit = Math.min(cMinX, Math.max(minX + 2, rowMinX[cMinXY] + 2));
      const rightLimit = Math.max(cMaxX + 1, Math.min(maxX - 1, rowMaxX[cMaxXY] - 1));
      const topLimit = Math.min(cMinY, Math.max(minY + 2, colMinY[cMinYX] + 2));
      const bottomLimit = Math.max(cMaxY + 1, Math.min(maxY - 1, colMaxY[cMaxYX] - 1));

      const bx0 = clamp(cMinX - padX, leftLimit, cMinX);
      const bx1 = clamp(cMaxX + padX + 1, cMaxX + 1, rightLimit);
      const by0 = clamp(cMinY - padY, topLimit, cMinY);
      const by1 = clamp(cMaxY + padY + 1, cMaxY + 1, bottomLimit);
      if (bx1 <= bx0 || by1 <= by0) continue;

      const box = [
        clamp(Math.round((by0 / workH) * 1000), 0, 1000),
        clamp(Math.round((bx0 / workW) * 1000), 0, 1000),
        clamp(Math.round((by1 / workH) * 1000), 0, 1000),
        clamp(Math.round((bx1 / workW) * 1000), 0, 1000),
      ];
      if (box[2] > box[0] && box[3] > box[1]) {
        rawBubbles.push({ box });
      }
    }
  }

  const ordered = sortReadingOrder(rawBubbles, (b) => b.box).slice(0, maxBubbles);
  return ordered.map((item, idx) => ({
    id: idx + 1,
    box: item.box,
  }));
}

/**
 * Draws numbered red Set-of-Mark guides onto a temporary API-bound canvas.
 *
 * @param {HTMLCanvasElement | OffscreenCanvas} canvas
 * @param {Array<{ id: number, box: [number, number, number, number] }>} bubbles
 */
export function annotateBubblesOnCanvas(canvas, bubbles) {
  if (!canvas || !Array.isArray(bubbles) || bubbles.length === 0) return;
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) return;

  const w = Number(canvas.width) || 0;
  const h = Number(canvas.height) || 0;
  if (w <= 0 || h <= 0) return;

  ctx.save();
  ctx.lineWidth = 2;
  ctx.font = 'bold 16px sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  for (const bubble of bubbles) {
    if (!bubble || !Array.isArray(bubble.box) || bubble.box.length !== 4) continue;
    const [ymin, xmin, ymax, xmax] = bubble.box;
    const x = clamp(Math.round((xmin / 1000) * w), 0, Math.max(0, w - 2));
    const y = clamp(Math.round((ymin / 1000) * h), 0, Math.max(0, h - 2));
    const bw = clamp(Math.round(((xmax - xmin) / 1000) * w), 4, w - x);
    const bh = clamp(Math.round(((ymax - ymin) / 1000) * h), 4, h - y);

    ctx.strokeStyle = '#ef4444';
    ctx.strokeRect(x, y, bw, bh);

    const label = String(bubble.id);
    const badgeW = Math.max(20, label.length * 10 + 10);
    const badgeH = 20;
    const bx = clamp(x, 0, Math.max(0, w - badgeW));
    const by = clamp(y, 0, Math.max(0, h - badgeH));

    ctx.fillStyle = '#ef4444';
    ctx.fillRect(bx, by, badgeW, badgeH);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, bx + 5, by + 2);
  }

  ctx.restore();
}

function resolveBackgroundTypeForBubble(bubble) {
  if (bubble?.kind === 'floating_text' || bubble?.kind === 'dark_bubble') {
    return 'complex';
  }
  return 'solid';
}

/**
 * Snaps Vision AI regions back to detected speech-bubble boxes using explicit
 * `bubbleId`, spatial overlap (`IoU >= 0.15`), or cardinality reading-order pairing.
 *
 * @param {Array<Object>} regions
 * @param {Array<{ id: number, box: [number, number, number, number], kind?: string }>} detectedBubbles
 */
export function snapRegionsToDetectedBubbles(regions, detectedBubbles) {
  if (!Array.isArray(regions)) return [];
  const cloned = regions.map((r) => (r && typeof r === 'object' ? { ...r } : r));
  if (!Array.isArray(detectedBubbles) || detectedBubbles.length === 0) {
    return cloned;
  }

  const bubbleById = new Map();
  for (const b of detectedBubbles) {
    if (b && Number.isInteger(b.id) && Array.isArray(b.box) && b.box.length === 4) {
      bubbleById.set(b.id, b);
    }
  }

  const usedIds = new Set();
  const matchedRegionIndices = new Set();

  // Pass A: Explicit bubbleId match
  for (let i = 0; i < cloned.length; i += 1) {
    const r = cloned[i];
    if (!r || typeof r !== 'object') continue;
    const rawId = r.bubbleId;
    if (rawId === undefined || rawId === null || rawId === '') continue;
    const parsedId = Number(rawId);
    if (!Number.isInteger(parsedId)) continue;
    const bubble = bubbleById.get(parsedId);
    if (bubble && !usedIds.has(bubble.id)) {
      r.box = [...bubble.box];
      r.backgroundType = resolveBackgroundTypeForBubble(bubble);
      usedIds.add(bubble.id);
      matchedRegionIndices.add(i);
    }
  }

  // Pass B1: Overlap snap (IoU >= 0.15) for remaining solid/dialogue regions
  const fallbackCandidateIndices = [];
  for (let i = 0; i < cloned.length; i += 1) {
    if (matchedRegionIndices.has(i)) continue;
    const r = cloned[i];
    if (!r || typeof r !== 'object') continue;
    const rawType = String(r.type ?? '').trim().toLowerCase();
    if (rawType === 'sfx') continue;
    const box = Array.isArray(r.box) ? r.box : Array.isArray(r.box_2d) ? r.box_2d : null;
    if (!box || box.length !== 4) continue;
    if (r.backgroundType === 'complex' && rawType !== 'dialogue' && rawType !== '') continue;
    fallbackCandidateIndices.push(i);
  }

  const stillUnmatchedIndices = [];
  for (const idx of fallbackCandidateIndices) {
    const r = cloned[idx];
    const rBox = Array.isArray(r.box) ? r.box : r.box_2d;
    let bestBubble = null;
    let bestIoU = 0;
    for (const b of detectedBubbles) {
      if (usedIds.has(b.id)) continue;
      const iou = computeBoxIoU(rBox, b.box);
      if (iou >= 0.15 && iou > bestIoU) {
        bestIoU = iou;
        bestBubble = b;
      }
    }
    if (bestBubble) {
      r.box = [...bestBubble.box];
      r.backgroundType = resolveBackgroundTypeForBubble(bestBubble);
      usedIds.add(bestBubble.id);
      matchedRegionIndices.add(idx);
    } else {
      stillUnmatchedIndices.push(idx);
    }
  }

  // Pass B2: Reading-order cardinality pairing when unmatched dialogue/solid count == unused bubbles count
  const unusedBubbles = sortReadingOrder(
    detectedBubbles.filter((b) => !usedIds.has(b.id)),
    (b) => b.box,
  );
  if (stillUnmatchedIndices.length > 0 && stillUnmatchedIndices.length === unusedBubbles.length) {
    const orderedRegionIndices = sortReadingOrder(stillUnmatchedIndices, (idx) => {
      const r = cloned[idx];
      return Array.isArray(r.box) ? r.box : r.box_2d;
    });
    for (let k = 0; k < orderedRegionIndices.length; k += 1) {
      const r = cloned[orderedRegionIndices[k]];
      const b = unusedBubbles[k];
      r.box = [...b.box];
      r.backgroundType = resolveBackgroundTypeForBubble(b);
      usedIds.add(b.id);
    }
  }

  return cloned;
}
