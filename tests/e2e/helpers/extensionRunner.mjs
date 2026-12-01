import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const DEFAULT_PROJECT_ROOT = 'D:\\manga-translator';

function normalizePlaywrightModule(mod) {
  if (!mod) return null;
  if (mod.chromium?.launchPersistentContext) return mod;
  if (mod.default?.chromium?.launchPersistentContext) return mod.default;
  return null;
}

export async function loadPlaywright(options = {}) {
  const importFn = options.importFn ?? ((specifier) => import(specifier));
  const projectRoot = options.projectRoot ?? DEFAULT_PROJECT_ROOT;
  const envPath = options.envModulePath ?? process.env.PLAYWRIGHT_MODULE_PATH;

  if (envPath) {
    try {
      const target = envPath.startsWith('file://') ? envPath : pathToFileURL(envPath).href;
      const mod = normalizePlaywrightModule(await importFn(target));
      if (mod) return mod;
    } catch {
      // fall through to standard resolution
    }
  }

  for (const pkgName of ['playwright', 'playwright-core']) {
    try {
      const mod = normalizePlaywrightModule(await importFn(pkgName));
      if (mod) return mod;
    } catch {
      // try next package
    }
  }

  // Only attempt createRequire against projectRoot when no custom importFn is injected
  // or when projectRoot explicitly has node_modules present.
  const pkgJsonPath = path.join(projectRoot, 'package.json');
  const nodeModulesPath = path.join(projectRoot, 'node_modules');
  if (!options.importFn && fs.existsSync(pkgJsonPath) && fs.existsSync(nodeModulesPath)) {
    const req = createRequire(pkgJsonPath);
    for (const pkgName of ['playwright', 'playwright-core']) {
      try {
        const resolved = req.resolve(pkgName);
        const mod = normalizePlaywrightModule(await importFn(pathToFileURL(resolved).href));
        if (mod) return mod;
      } catch {
        // try next package
      }
    }
  }

  throw new Error(
    'Playwright is not installed. Run "npm install --save-dev playwright" in D:\\manga-translator (tried playwright and playwright-core).',
  );
}

function isHeadlessShellPath(p) {
  return /headless[-_]shell/i.test(String(p || ''));
}

export function resolveChromiumExecutable(options = {}) {
  const existsSync = options.existsSync ?? fs.existsSync;
  const readdirSync = options.readdirSync ?? fs.readdirSync;
  const env = options.env ?? process.env;
  const localAppData =
    options.localAppData !== undefined ? options.localAppData : env?.LOCALAPPDATA;
  const platform = options.platform ?? process.platform;

  const explicit = options.executablePath || env?.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit && !isHeadlessShellPath(explicit) && existsSync(explicit)) {
    return explicit;
  }

  if (localAppData) {
    const msPlaywrightDir = path.join(localAppData, 'ms-playwright');
    let entries = [];
    try {
      entries = readdirSync(msPlaywrightDir, { withFileTypes: true });
    } catch {
      entries = [];
    }

    const chromiumDirs = entries
      .map((entry) => (typeof entry === 'string' ? entry : entry.name))
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.slice('chromium-'.length)) - Number(a.slice('chromium-'.length)));

    for (const dirName of chromiumDirs) {
      const baseDir = path.join(msPlaywrightDir, dirName);
      const candidates =
        platform === 'win32'
          ? [
              path.join(baseDir, 'chrome-win64', 'chrome.exe'),
              path.join(baseDir, 'chrome-win', 'chrome.exe'),
            ]
          : platform === 'darwin'
            ? [
                path.join(
                  baseDir,
                  'chrome-mac',
                  'Google Chrome for Testing.app',
                  'Contents',
                  'MacOS',
                  'Google Chrome for Testing',
                ),
              ]
            : [path.join(baseDir, 'chrome-linux', 'chrome')];

      for (const candidate of candidates) {
        if (!isHeadlessShellPath(candidate) && existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  try {
    const pwExec = options.playwrightChromium?.executablePath?.();
    if (pwExec && !isHeadlessShellPath(pwExec) && existsSync(pwExec)) {
      return pwExec;
    }
  } catch {
    // ignore Playwright default lookup failure
  }

  return null;
}

async function firstVisibleLocator(page, selectors, timeoutMs = 1500) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    try {
      if ((await loc.count()) > 0) {
        await loc.waitFor({ state: 'visible', timeout: timeoutMs });
        return loc;
      }
    } catch {
      // try next selector
    }
  }
  return null;
}

async function firstExistingLocator(page, selectors) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) > 0) {
      return loc;
    }
  }
  return null;
}

async function removeDirWithRetry(dirPath, attempts = 5) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1 || (err?.code !== 'EBUSY' && err?.code !== 'EPERM')) {
        return;
      }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
}

export function resolveSidePanelPath(extensionDir, options = {}) {
  const manifestPath = path.join(path.resolve(extensionDir), 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const defaultSidePanelPath = manifest?.side_panel?.default_path || 'src/sidepanel/sidepanel.html';
  return String(options.sidePanelPath ?? defaultSidePanelPath).replace(/^\/+/, '');
}

export async function launchExtensionContext(options = {}) {
  const extensionDir = path.resolve(options.extensionDir ?? DEFAULT_PROJECT_ROOT);
  const manifestPath = path.join(extensionDir, 'manifest.json');
  if (!fs.existsSync(extensionDir)) {
    throw new Error(`Extension directory does not exist: ${extensionDir}`);
  }
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Extension manifest.json not found at: ${manifestPath}`);
  }
  const sidePanelPath = resolveSidePanelPath(extensionDir, options);

  const pw = options.playwright ?? (await loadPlaywright({
    importFn: options.importFn,
    projectRoot: extensionDir,
  }));

  const resolvedUserDataDir =
    options.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'manga-translator-e2e-'));
  const ownsUserDataDir = !options.userDataDir;
  const timeoutMs = options.timeoutMs ?? 15000;
  const headless = options.headless ?? true;
  const viewport = options.viewport ?? { width: 1280, height: 900 };

  const executablePath = resolveChromiumExecutable({
    executablePath: options.executablePath,
    playwrightChromium: pw.chromium,
  });

  const launchOptions = {
    headless,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
    viewport,
  };

  if (executablePath) {
    launchOptions.executablePath = executablePath;
  } else {
    launchOptions.channel = 'chromium';
  }

  const context = await pw.chromium.launchPersistentContext(resolvedUserDataDir, launchOptions);

  let serviceWorker = context.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: timeoutMs });
  }

  const extensionId = new URL(serviceWorker.url()).hostname;
  if (!/^[a-p]{32}$/.test(extensionId)) {
    await context.close().catch(() => {});
    if (ownsUserDataDir) await removeDirWithRetry(resolvedUserDataDir);
    throw new Error(`Unexpected extension ID from service worker URL: ${serviceWorker.url()}`);
  }

  const sidePanelUrl = `chrome-extension://${extensionId}/${sidePanelPath}`;
  let chapterPage = null;
  let sidePanelPage = null;

  async function waitForSidePanelReady(page, waitTimeout = timeoutMs) {
    await page.waitForSelector('#translate-btn, button:has-text("แปลหน้านี้")', {
      state: 'attached',
      timeout: waitTimeout,
    });
  }

  async function ensureChapterTabActive() {
    if (chapterPage && !chapterPage.isClosed()) {
      await chapterPage.bringToFront();
    }
  }

  async function ensureSidePanelPage() {
    if (!sidePanelPage || sidePanelPage.isClosed()) {
      sidePanelPage = await context.newPage();
      await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await waitForSidePanelReady(sidePanelPage, timeoutMs);
      await ensureChapterTabActive();
    }
    return sidePanelPage;
  }

  async function openChapterAndSidePanel(chapterUrl, { waitUntil = 'load', timeoutMs: navTimeout = timeoutMs } = {}) {
    const existingPages = context.pages().filter((p) => !p.isClosed() && p !== sidePanelPage);
    if (existingPages.length > 0 && existingPages[0].url() === 'about:blank') {
      chapterPage = existingPages[0];
    } else if (!chapterPage || chapterPage.isClosed()) {
      chapterPage = await context.newPage();
    }

    // Navigate without scrolling so lazy-load extraction tests remain un-scrolled
    await chapterPage.goto(chapterUrl, { waitUntil, timeout: navTimeout });

    if (sidePanelPage && !sidePanelPage.isClosed()) {
      await sidePanelPage.reload({ waitUntil: 'domcontentloaded', timeout: navTimeout });
    } else {
      sidePanelPage = await context.newPage();
      await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded', timeout: navTimeout });
    }
    await waitForSidePanelReady(sidePanelPage, navTimeout);
    await ensureChapterTabActive();
    return { chapterPage, sidePanelPage };
  }

  async function reopenSidePanel({ timeoutMs: navTimeout = timeoutMs } = {}) {
    if (sidePanelPage && !sidePanelPage.isClosed()) {
      await sidePanelPage.close();
    }
    sidePanelPage = await context.newPage();
    await sidePanelPage.goto(sidePanelUrl, { waitUntil: 'domcontentloaded', timeout: navTimeout });
    await waitForSidePanelReady(sidePanelPage, navTimeout);
    await ensureChapterTabActive();
    return sidePanelPage;
  }

  async function configureSettings({
    provider,
    apiKey,
    baseUrl,
    model,
    styleMode,
    skipSfx,
    fontSize,
    viewportFirst,
    smartBatching,
    theaterMode,
    theaterWidth,
    maxCacheMb,
    autoTranslateSite,
    hideClutter,
    nightDimmer,
    warmPaper,
    autoScrollSpeed,
    fallbackModel,
    preApiFilter,
    enhanceApiImage,
    advancedLocalDetector,
    dhashCache,
    dailyQuotaLimit,
  } = {}) {
    const sp = await ensureSidePanelPage();
    const providerSel = ['#provider-select', '[name="provider"]'];
    let providerLoc = await firstVisibleLocator(sp, providerSel, 500);
    if (!providerLoc) {
      const toggle = await firstExistingLocator(sp, [
        '#settings-toggle-btn',
        'button:has-text("ตั้งค่า")',
        '[data-testid="settings-toggle"]',
      ]);
      if (toggle) await toggle.click();
      providerLoc = await firstVisibleLocator(sp, providerSel, 3000);
    }

    if (provider !== undefined && providerLoc) {
      await providerLoc.selectOption(provider);
    }

    if (apiKey !== undefined) {
      const apiLoc = await firstExistingLocator(sp, ['#api-key-input', '[name="apiKey"]']);
      if (apiLoc) await apiLoc.fill(String(apiKey));
    }

    if (baseUrl !== undefined) {
      const baseLoc = await firstExistingLocator(sp, ['#base-url-input', '[name="baseUrl"]']);
      if (baseLoc) await baseLoc.fill(String(baseUrl));
    }

    if (model !== undefined) {
      const modelLoc = await firstExistingLocator(sp, ['#model-input', '[name="model"]']);
      if (modelLoc) {
        const tag = await modelLoc.evaluate((el) => el.tagName.toLowerCase());
        if (tag === 'select') {
          await modelLoc.selectOption(String(model));
        } else {
          await modelLoc.fill(String(model));
        }
      }
    }

    if (styleMode !== undefined) {
      const styleLoc = await firstExistingLocator(sp, ['#style-mode-select', '[name="styleMode"]']);
      if (styleLoc) {
        const tag = await styleLoc.evaluate((el) => el.tagName.toLowerCase());
        if (tag === 'select') {
          await styleLoc.selectOption(String(styleMode));
        } else {
          await styleLoc.fill(String(styleMode));
        }
      } else {
        const labelMap = {
          wuxia: 'กำลังภายใน',
          general: 'ทั่วไป',
          fantasy: 'แฟนตาซี',
        };
        const labelText = labelMap[styleMode] || styleMode;
        const radio = await firstExistingLocator(sp, [
          `input[type="radio"][value="${styleMode}"]`,
          `label:has-text("${labelText}")`,
        ]);
        if (radio) await radio.click();
      }
    }

    if (skipSfx !== undefined) {
      const sfxLoc = await firstExistingLocator(sp, ['#skip-sfx-checkbox', '[name="skipSfx"]']);
      if (sfxLoc) await sfxLoc.setChecked(Boolean(skipSfx));
    }

    if (viewportFirst !== undefined) {
      const vpLoc = await firstExistingLocator(sp, ['#viewport-first-checkbox', '[name="viewportFirst"]']);
      if (vpLoc) await vpLoc.setChecked(Boolean(viewportFirst));
    }

    if (smartBatching !== undefined) {
      const sbLoc = await firstExistingLocator(sp, ['#smart-batching-checkbox', '[name="smartBatching"]']);
      if (sbLoc) await sbLoc.setChecked(Boolean(smartBatching));
    }

    if (theaterMode !== undefined) {
      const tmLoc = await firstExistingLocator(sp, ['#theater-mode-checkbox', '[name="theaterMode"]']);
      if (tmLoc) await tmLoc.setChecked(Boolean(theaterMode));
    }

    if (theaterWidth !== undefined) {
      const twLoc = await firstExistingLocator(sp, ['#theater-width-select', '[name="theaterWidth"]']);
      if (twLoc) await twLoc.selectOption(String(theaterWidth));
    }

    if (maxCacheMb !== undefined) {
      const mcLoc = await firstExistingLocator(sp, ['#max-cache-mb-input', '[name="maxCacheMb"]']);
      if (mcLoc) await mcLoc.fill(String(maxCacheMb));
    }

    if (hideClutter !== undefined) {
      const hcLoc = await firstExistingLocator(sp, ['#hide-clutter-checkbox', '[name="hideClutter"]']);
      if (hcLoc) await hcLoc.setChecked(Boolean(hideClutter));
    }

    if (autoTranslateSite !== undefined) {
      const atLoc = await firstExistingLocator(sp, ['#auto-translate-site-checkbox', '[name="autoTranslateSite"]']);
      if (atLoc) await atLoc.setChecked(Boolean(autoTranslateSite));
    }

    if (warmPaper !== undefined) {
      const wpLoc = await firstExistingLocator(sp, ['#warm-paper-checkbox', '[name="warmPaper"]']);
      if (wpLoc) await wpLoc.setChecked(Boolean(warmPaper));
    }

    if (nightDimmer !== undefined) {
      const ndLoc = await firstExistingLocator(sp, ['#night-dimmer-range', '[name="nightDimmer"]']);
      if (ndLoc) {
        await ndLoc.evaluate((el, val) => {
          el.value = String(val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, nightDimmer);
      }
    }

    if (autoScrollSpeed !== undefined) {
      const asLoc = await firstExistingLocator(sp, ['#autoscroll-speed-input', '[name="autoScrollSpeed"]']);
      if (asLoc) await asLoc.fill(String(autoScrollSpeed));
    }

    if (fallbackModel !== undefined) {
      const fmLoc = await firstExistingLocator(sp, ['#fallback-model-input', '[name="fallbackModel"]']);
      if (fmLoc) await fmLoc.fill(String(fallbackModel));
    }

    if (preApiFilter !== undefined) {
      const pfLoc = await firstExistingLocator(sp, ['#pre-api-filter-checkbox', '[name="preApiFilter"]']);
      if (pfLoc) await pfLoc.setChecked(Boolean(preApiFilter));
    }

    if (enhanceApiImage !== undefined) {
      const ehLoc = await firstExistingLocator(sp, ['#enhance-api-image-checkbox', '[name="enhanceApiImage"]']);
      if (ehLoc) await ehLoc.setChecked(Boolean(enhanceApiImage));
    }

    if (advancedLocalDetector !== undefined) {
      const adLoc = await firstExistingLocator(sp, ['#advanced-detector-checkbox', '[name="advancedLocalDetector"]']);
      if (adLoc) await adLoc.setChecked(Boolean(advancedLocalDetector));
    }

    if (dhashCache !== undefined) {
      const dhLoc = await firstExistingLocator(sp, ['#dhash-cache-checkbox', '[name="dhashCache"]']);
      if (dhLoc) await dhLoc.setChecked(Boolean(dhashCache));
    }

    if (dailyQuotaLimit !== undefined) {
      const dqLoc = await firstExistingLocator(sp, ['#daily-quota-limit-input', '[name="dailyQuotaLimit"]']);
      if (dqLoc) await dqLoc.fill(String(dailyQuotaLimit));
    }

    if (fontSize !== undefined) {
      await setFontSize(fontSize);
    }

    const saveBtn = await firstVisibleLocator(
      sp,
      ['#save-settings-btn', 'button:has-text("บันทึก")'],
      500,
    );
    if (saveBtn) {
      await saveBtn.click();
    }

    // Ensure translate button isn't covered if settings is a modal/drawer
    const translateLoc = await firstVisibleLocator(
      sp,
      ['#translate-btn', 'button:has-text("แปลหน้านี้")'],
      300,
    );
    if (!translateLoc) {
      const toggle = await firstExistingLocator(sp, [
        '#settings-toggle-btn',
        'button:has-text("ตั้งค่า")',
        '[data-testid="settings-toggle"]',
      ]);
      if (toggle) await toggle.click();
    }
  }

  async function configureGlossary({ seriesPrefix, entries = [], mode = 'replace' } = {}) {
    const sp = await ensureSidePanelPage();
    const prefixSel = ['#glossary-prefix-input', '[name="seriesPrefix"]', '#glossary-source-input'];
    let sourceLoc = await firstVisibleLocator(sp, prefixSel, 500);
    if (!sourceLoc) {
      const toggle = await firstExistingLocator(sp, [
        '#glossary-toggle-btn',
        'button:has-text("คลังคำศัพท์")',
        'button:has-text("Glossary")',
      ]);
      if (toggle) await toggle.click();
      sourceLoc = await firstVisibleLocator(sp, prefixSel, 3000);
    }

    if (seriesPrefix !== undefined) {
      const prefixLoc = await firstExistingLocator(sp, ['#glossary-prefix-input', '[name="seriesPrefix"]']);
      if (prefixLoc) await prefixLoc.fill(String(seriesPrefix));
    }

    if (mode === 'replace') {
      for (let guard = 0; guard < 50; guard++) {
        const delBtn = await firstVisibleLocator(
          sp,
          ['.glossary-delete-btn', '#glossary-panel button:has-text("ลบ")', 'button.delete-glossary-entry'],
          200,
        );
        if (!delBtn) break;
        await delBtn.click();
      }
    }

    for (const entry of entries) {
      const srcInput = await firstExistingLocator(sp, ['#glossary-source-input', '[name="glossarySource"]']);
      const tgtInput = await firstExistingLocator(sp, ['#glossary-target-input', '[name="glossaryTarget"]']);
      if (srcInput) await srcInput.fill(String(entry.source ?? ''));
      if (tgtInput) await tgtInput.fill(String(entry.target ?? ''));

      if (entry.category !== undefined) {
        const catLoc = await firstExistingLocator(sp, ['#glossary-category-select', '[name="glossaryCategory"]']);
        if (catLoc) await catLoc.selectOption(String(entry.category));
      }
      if (entry.notes !== undefined) {
        const notesLoc = await firstExistingLocator(sp, ['#glossary-notes-input', '[name="glossaryNotes"]']);
        if (notesLoc) await notesLoc.fill(String(entry.notes));
      }

      const addBtn = await firstExistingLocator(sp, ['#glossary-add-btn', 'button:has-text("เพิ่มคำศัพท์")']);
      if (addBtn) await addBtn.click();
    }

    const saveBtn = await firstVisibleLocator(
      sp,
      ['#glossary-save-btn', '#glossary-panel button:has-text("บันทึก")'],
      500,
    );
    if (saveBtn) await saveBtn.click();

    const translateLoc = await firstVisibleLocator(
      sp,
      ['#translate-btn', 'button:has-text("แปลหน้านี้")'],
      300,
    );
    if (!translateLoc) {
      const toggle = await firstExistingLocator(sp, [
        '#glossary-toggle-btn',
        'button:has-text("คลังคำศัพท์")',
        'button:has-text("Glossary")',
      ]);
      if (toggle) await toggle.click();
    }
  }

  async function getProgress() {
    const sp = await ensureSidePanelPage();
    return sp.evaluate(() => {
      const textEl = document.querySelector('#progress-text');
      const pctEl = document.querySelector('#progress-percent');
      const barEl = document.querySelector('#progress-bar');
      const text = textEl?.textContent?.trim() || '';
      const percentText = pctEl?.textContent?.trim() || '';
      const raw = `${text} ${percentText}`.trim();

      const countMatch = raw.match(/(\d+)\s*\/\s*(\d+)\s*รูป/);
      const pctMatch = raw.match(/(\d+(?:\.\d+)?)\s*%/);

      const current = countMatch ? Number(countMatch[1]) : null;
      const total = countMatch ? Number(countMatch[2]) : null;
      let percent = pctMatch ? Number(pctMatch[1]) : null;
      if (percent === null && barEl) {
        const val = barEl.getAttribute('aria-valuenow') ?? barEl.value;
        if (val !== null && val !== undefined && val !== '') {
          percent = Number(val);
        }
      }

      return { text, percentText, percent, current, total, raw };
    });
  }

  async function triggerTranslate({ waitForIdle = false, timeoutMs: waitTimeout = 30000 } = {}) {
    const sp = await ensureSidePanelPage();
    const btn = await firstExistingLocator(sp, ['#translate-btn', 'button:has-text("แปลหน้านี้")']);
    if (!btn) {
      throw new Error('Translate button (#translate-btn) not found in Side Panel');
    }
    await btn.click();

    if (waitForIdle) {
      const deadline = Date.now() + waitTimeout;
      let isDone = false;
      while (Date.now() < deadline) {
        const state = await sp.evaluate(() => {
          const stopBtn = document.querySelector('#stop-btn');
          const translateBtn = document.querySelector('#translate-btn');
          const text = document.querySelector('#progress-text')?.textContent || '';
          const pct = document.querySelector('#progress-percent')?.textContent || '';
          const raw = `${text} ${pct}`;
          const m = raw.match(/(\d+)\s*\/\s*(\d+)\s*รูป/);
          const current = m ? Number(m[1]) : null;
          const total = m ? Number(m[2]) : null;
          const stopInactive =
            !stopBtn || stopBtn.disabled || getComputedStyle(stopBtn).display === 'none';
          const translateReady = translateBtn && !translateBtn.disabled;
          const doneByCount = current !== null && total !== null && total > 0 && current === total;
          return {
            done: (stopInactive && translateReady && doneByCount) || (doneByCount && raw.includes('100%')),
          };
        });
        if (state.done) {
          isDone = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!isDone) {
        throw new Error(`Timed out waiting for translation to finish after ${waitTimeout}ms`);
      }
    }
  }

  async function clickStop() {
    const sp = await ensureSidePanelPage();
    const btn = await firstExistingLocator(sp, ['#stop-btn', 'button:has-text("หยุด")']);
    if (!btn) {
      throw new Error('Stop button (#stop-btn) not found in Side Panel');
    }
    await btn.click();
  }

  async function clickToggleOriginal() {
    const sp = await ensureSidePanelPage();
    const btn = await firstExistingLocator(sp, [
      '#toggle-original-btn',
      'button:has-text("ดูต้นฉบับ")',
      'button:has-text("ดูฉบับแปล")',
    ]);
    if (!btn) {
      throw new Error('Toggle original button (#toggle-original-btn) not found in Side Panel');
    }
    await btn.click();
  }

  async function setFontSize(value) {
    const sp = await ensureSidePanelPage();
    const strVal = String(value);
    const selectLoc = await firstExistingLocator(sp, ['#font-size-select', '[name="fontSize"]']);
    if (selectLoc) {
      await selectLoc.selectOption(strVal);
      return;
    }
    const sliderLoc = await firstExistingLocator(sp, ['#font-size-slider', 'input[type="range"]']);
    if (sliderLoc) {
      const numericMap = { small: '0.85', medium: '1.0', large: '1.2' };
      const targetVal = numericMap[strVal] ?? strVal;
      await sliderLoc.evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, targetVal);
      return;
    }
    const presetBtn = await firstExistingLocator(sp, [`[data-font-size="${strVal}"]`]);
    if (presetBtn) {
      await presetBtn.click();
      return;
    }
    throw new Error('Font size control not found in Side Panel');
  }

  async function clickRetranslatePanel(panelIndex) {
    const sp = await ensureSidePanelPage();
    const btn = await firstExistingLocator(sp, [
      `.retranslate-panel-btn[data-panel-index="${panelIndex}"]`,
      `[data-panel-index="${panelIndex}"] .retranslate-panel-btn`,
      `[data-panel-index="${panelIndex}"] button:has-text("Re-translate this panel")`,
    ]);
    if (!btn) {
      throw new Error(`Re-translate button for panel ${panelIndex} not found`);
    }
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
  }

  return {
    context,
    extensionId,
    extensionDir,
    sidePanelPath,
    sidePanelUrl,
    serviceWorker,
    getChapterPage: () => chapterPage,
    getSidePanelPage: () => sidePanelPage,
    openChapterAndSidePanel,
    reopenSidePanel,
    configureSettings,
    configureGlossary,
    triggerTranslate,
    clickStop,
    clickToggleOriginal,
    setFontSize,
    clickRetranslatePanel,
    getProgress,
    async close() {
      await context.close().catch(() => {});
      if (ownsUserDataDir) {
        await removeDirWithRetry(resolvedUserDataDir);
      }
    },
  };
}
