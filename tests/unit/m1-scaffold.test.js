import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function walkFiles(dir, { skipDirs = new Set(['node_modules', '.git']) } = {}) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push({ type: 'dir', name: entry.name, full });
      results.push(...walkFiles(full, { skipDirs }));
    } else {
      results.push({ type: 'file', name: entry.name, full });
    }
  }
  return results;
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.subarray(0, 8);
  const expectedMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(magic.equals(expectedMagic), `Invalid PNG signature in ${filePath}`);
  const chunkType = buf.subarray(12, 16).toString('ascii');
  assert.equal(chunkType, 'IHDR', `First PNG chunk must be IHDR in ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function removeDirWithRetry(dirPath, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

describe('M1 Scaffold, Legacy Cleanup, Fonts & Chromium MV3 Load', () => {
  it('removes all legacy Python/FastAPI/web-app artifacts', () => {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'backend')), false, 'backend/ must be removed');
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'frontend')), false, 'frontend/ must be removed');
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'download_font.py')), false, 'download_font.py must be removed');

    const entries = walkFiles(REPO_ROOT);
    const forbidden = entries.filter(
      (e) =>
        e.name.endsWith('.py') ||
        e.name.endsWith('.pyc') ||
        e.name === '__pycache__' ||
        e.name === 'requirements.txt',
    );
    assert.deepEqual(forbidden, [], `Found forbidden legacy artifacts: ${forbidden.map((f) => f.full).join(', ')}`);
  });

  it('preserves NotoSansThai-Bold.ttf and NotoSansThai-Regular.ttf with exact sizes & SHA-256', () => {
    const boldPath = path.join(REPO_ROOT, 'fonts', 'NotoSansThai-Bold.ttf');
    const regPath = path.join(REPO_ROOT, 'fonts', 'NotoSansThai-Regular.ttf');

    assert.ok(fs.existsSync(boldPath), 'fonts/NotoSansThai-Bold.ttf must exist');
    assert.ok(fs.existsSync(regPath), 'fonts/NotoSansThai-Regular.ttf must exist');

    const boldBuf = fs.readFileSync(boldPath);
    const regBuf = fs.readFileSync(regPath);

    assert.equal(boldBuf.length, 176136);
    assert.equal(regBuf.length, 173148);

    assert.ok(boldBuf.subarray(0, 4).equals(Buffer.from([0x00, 0x01, 0x00, 0x00])));
    assert.ok(regBuf.subarray(0, 4).equals(Buffer.from([0x00, 0x01, 0x00, 0x00])));

    const boldSha = crypto.createHash('sha256').update(boldBuf).digest('hex').toUpperCase();
    const regSha = crypto.createHash('sha256').update(regBuf).digest('hex').toUpperCase();
    assert.equal(boldSha, '5DEC5B080DAB13DE9D2295437C0FF3EC05C9E75587DFC31358C005EB4EFA5E70');
    assert.equal(regSha, '27170C049660B2F962D3ED28441FD20F4C743503CA031FEC9C2B4542D6C52736');
  });

  it('provides valid MV3 manifest.json and valid RGBA PNG icons', () => {
    const manifestPath = path.join(REPO_ROOT, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.equal(manifest.manifest_version, 3);
    for (const perm of ['sidePanel', 'storage', 'unlimitedStorage', 'activeTab', 'scripting', 'tabs']) {
      assert.ok(manifest.permissions.includes(perm), `Missing permission: ${perm}`);
    }
    assert.ok(manifest.host_permissions.includes('https://*/*'));
    assert.ok(manifest.host_permissions.includes('http://*/*'));
    assert.equal(manifest.background?.type, 'module');
    assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.background.service_worker)));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.side_panel.default_path)));

    for (const size of [16, 48, 128]) {
      const iconRel = manifest.icons[String(size)];
      const iconAbs = path.join(REPO_ROOT, iconRel);
      assert.ok(fs.existsSync(iconAbs), `Missing icon ${iconRel}`);
      assert.deepEqual(readPngDimensions(iconAbs), { width: size, height: size });
    }

    const resources = manifest.web_accessible_resources?.[0]?.resources ?? [];
    assert.ok(resources.includes('fonts/NotoSansThai-Regular.ttf'));
    assert.ok(resources.includes('fonts/NotoSansThai-Bold.ttf'));
  });

  it('loads cleanly in headless Chromium 1243, loads NotoSansThai 400/700, and executes IndexedDB cache round-trip', async () => {
    const exePath = chromium.executablePath();
    assert.ok(
      exePath.includes('chromium-1243'),
      `Expected Playwright chromium-1243 executable, got: ${exePath}`,
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
    const sidePanelPath = manifest.side_panel.default_path.replace(/^\//, '');
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-translator-m1-'));

    const swErrors = [];
    const consoleErrors = [];
    const pageErrors = [];
    let context;

    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        channel: 'chromium',
        headless: true,
        args: [
          `--disable-extensions-except=${REPO_ROOT}`,
          `--load-extension=${REPO_ROOT}`,
        ],
      });

      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15000 });
      }
      serviceWorker.on('pageerror', (err) => swErrors.push(String(err)));

      const extensionId = new URL(serviceWorker.url()).host;
      assert.ok(extensionId, 'Expected non-empty extension ID from service worker URL');

      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });
      page.on('pageerror', (err) => pageErrors.push(String(err)));

      const sidePanelUrl = `chrome-extension://${extensionId}/${sidePanelPath}`;
      await page.goto(sidePanelUrl, { waitUntil: 'load' });

      const envCheck = await page.evaluate(async () => {
        await document.fonts.load('400 16px NotoSansThai');
        await document.fonts.load('700 16px NotoSansThai');
        return {
          hasSidePanel: typeof chrome?.sidePanel !== 'undefined',
          hasStorageLocal: typeof chrome?.storage?.local !== 'undefined',
          hasIndexedDB: typeof indexedDB !== 'undefined',
          regularLoaded: document.fonts.check('400 16px NotoSansThai'),
          boldLoaded: document.fonts.check('700 16px NotoSansThai'),
        };
      });

      assert.equal(envCheck.hasSidePanel, true);
      assert.equal(envCheck.hasStorageLocal, true);
      assert.equal(envCheck.hasIndexedDB, true);
      assert.equal(envCheck.regularLoaded, true, 'NotoSansThai weight 400 should load');
      assert.equal(envCheck.boldLoaded, true, 'NotoSansThai weight 700 should load');

      // Live IndexedDB round-trip using src/shared/cache.js inside extension context
      const idbResult = await page.evaluate(async () => {
        const cache = await import('/src/shared/cache.js');
        const constants = await import('/src/shared/constants.js');
        const settingsHash = constants.computeSettingsHash(constants.DEFAULT_SETTINGS, [
          { source: 'Elder Han', target: 'ผู้อาวุโสหาน', category: 'character' },
        ]);
        const chapterUrl = 'https://example.com/series/martial-peak/chapter-1';
        const key1 = cache.buildPanelCacheKey({ chapterUrl, panelKey: 'panel-1', settingsHash });
        const key2 = cache.buildPanelCacheKey({ chapterUrl, panelKey: 'panel-2', settingsHash });

        const regionsInput = [{ box: [10, 10, 100, 200], type: 'dialogue', sourceText: 'Hello', thaiText: 'สวัสดี', backgroundType: 'solid' }];
        const entry1 = {
          key: key1,
          chapterUrl,
          panelKey: 'panel-1',
          panelIndex: 0,
          settingsHash,
          originalWidth: 800,
          originalHeight: 1200,
          regions: regionsInput,
        };
        await cache.clearAllCache();
        const saved1 = await cache.setCachedPanel(entry1);
        const setClonedRegions = saved1.regions !== regionsInput;

        let emptySetThrewTypeError = false;
        try {
          await cache.setCachedPanel({});
        } catch (err) {
          emptySetThrewTypeError = err instanceof TypeError;
        }

        await cache.setCachedPanel({
          key: key2,
          chapterUrl,
          panelKey: 'panel-2',
          panelIndex: 1,
          settingsHash,
          originalWidth: 800,
          originalHeight: 1200,
          regions: [{ box: [20, 20, 120, 220], type: 'narration', sourceText: 'Next', thaiText: 'ถัดไป', backgroundType: 'complex' }],
        });

        const fetched1 = await cache.getCachedPanel(key1);
        const chapterListBefore = await cache.getCachedChapterPanels(chapterUrl);
        const delMissingBefore = await cache.deleteCachedPanel('non-existent-key-xyz');
        const delExisting = await cache.deleteCachedPanel(key1);
        const delExistingAgain = await cache.deleteCachedPanel(key1);
        const afterDelete1 = await cache.getCachedPanel(key1);
        const chapterListAfter = await cache.getCachedChapterPanels(chapterUrl);
        await cache.clearAllCache();

        return {
          fetched1Thai: fetched1?.regions?.[0]?.thaiText,
          chapterCountBefore: chapterListBefore.length,
          setClonedRegions,
          emptySetThrewTypeError,
          delMissingBefore,
          delExisting,
          delExistingAgain,
          afterDeleteIsNull: afterDelete1 === null,
          chapterCountAfter: chapterListAfter.length,
          remainingPanelKey: chapterListAfter[0]?.panelKey,
        };
      });

      assert.equal(idbResult.fetched1Thai, 'สวัสดี');
      assert.equal(idbResult.chapterCountBefore, 2);
      assert.equal(idbResult.setClonedRegions, true);
      assert.equal(idbResult.emptySetThrewTypeError, true);
      assert.equal(idbResult.delMissingBefore, false);
      assert.equal(idbResult.delExisting, true);
      assert.equal(idbResult.delExistingAgain, false);
      assert.equal(idbResult.afterDeleteIsNull, true);
      assert.equal(idbResult.chapterCountAfter, 1);
      assert.equal(idbResult.remainingPanelKey, 'panel-2');

      assert.deepEqual(swErrors, [], `Service worker errors: ${swErrors.join('; ')}`);
      assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
      assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    } finally {
      if (context) {
        await context.close();
      }
      await removeDirWithRetry(userDataDir);
    }
  });
});
