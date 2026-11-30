import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parsePngDimensions } from './fixtures/pngBuilder.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 60000;

function collectWorkspaceEntries(dirPath, results = []) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const fullPath = path.join(dirPath, entry.name);
    results.push({ fullPath, name: entry.name, isDirectory: entry.isDirectory() });
    if (entry.isDirectory()) {
      collectWorkspaceEntries(fullPath, results);
    }
  }
  return results;
}

describe('Tier 1 — F1 Extension Manifest, Startup & Clean Architecture', () => {
  it(
    '[F1] manifest.json declares valid MV3 schema, required permissions, host permissions, module SW, side panel, and font resources',
    () => {
      const manifestPath = path.join(PROJECT_ROOT, 'manifest.json');
      assert.ok(fs.existsSync(manifestPath), 'manifest.json must exist at project root');

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      assert.equal(manifest.manifest_version, 3);
      assert.equal(typeof manifest.name, 'string');
      assert.ok(manifest.name.trim().length > 0);
      assert.equal(typeof manifest.version, 'string');

      const requiredPermissions = [
        'sidePanel',
        'storage',
        'unlimitedStorage',
        'activeTab',
        'scripting',
        'tabs',
      ];
      for (const perm of requiredPermissions) {
        assert.ok(
          Array.isArray(manifest.permissions) && manifest.permissions.includes(perm),
          `manifest.permissions must include "${perm}"`,
        );
      }

      assert.ok(
        Array.isArray(manifest.host_permissions) &&
          manifest.host_permissions.includes('https://*/*') &&
          manifest.host_permissions.includes('http://*/*'),
        'manifest.host_permissions must include https://*/* and http://*/*',
      );

      assert.equal(manifest.background?.type, 'module');
      assert.ok(manifest.background?.service_worker, 'background.service_worker must be declared');
      assert.ok(
        fs.existsSync(path.join(PROJECT_ROOT, manifest.background.service_worker)),
        `Service worker file missing: ${manifest.background.service_worker}`,
      );

      assert.ok(manifest.side_panel?.default_path, 'side_panel.default_path must be declared');
      assert.ok(
        fs.existsSync(path.join(PROJECT_ROOT, manifest.side_panel.default_path)),
        `Side panel HTML missing: ${manifest.side_panel.default_path}`,
      );

      const warResources = (manifest.web_accessible_resources || []).flatMap(
        (entry) => entry.resources || [],
      );
      assert.ok(
        warResources.includes('fonts/NotoSansThai-Regular.ttf'),
        'web_accessible_resources must expose fonts/NotoSansThai-Regular.ttf',
      );
      assert.ok(
        warResources.includes('fonts/NotoSansThai-Bold.ttf'),
        'web_accessible_resources must expose fonts/NotoSansThai-Bold.ttf',
      );
    },
  );

  it(
    '[F1] legacy Python, FastAPI, EasyOCR, and web-app files are completely removed from workspace',
    () => {
      const legacyPaths = [
        'backend',
        'frontend',
        'download_font.py',
        'backend/main.py',
        'backend/ocr_engine.py',
        'backend/translator.py',
        'backend/image_processor.py',
        'backend/pipeline.py',
        'backend/requirements.txt',
        'frontend/index.html',
        'frontend/app.js',
        'frontend/style.css',
      ];

      for (const rel of legacyPaths) {
        assert.equal(
          fs.existsSync(path.join(PROJECT_ROOT, rel)),
          false,
          `Legacy path must not exist: ${rel}`,
        );
      }

      const entries = collectWorkspaceEntries(PROJECT_ROOT);
      const forbidden = entries.filter(
        (e) =>
          e.name.endsWith('.py') ||
          e.name.endsWith('.pyc') ||
          e.name === 'requirements.txt' ||
          e.name === '__pycache__',
      );
      assert.deepEqual(
        forbidden.map((f) => f.fullPath),
        [],
        'Workspace must contain zero Python/legacy files',
      );
    },
  );

  it(
    '[F1] preserved Thai TrueType fonts and extension PNG icons exist with valid binary headers and dimensions',
    () => {
      const regularPath = path.join(PROJECT_ROOT, 'fonts', 'NotoSansThai-Regular.ttf');
      const boldPath = path.join(PROJECT_ROOT, 'fonts', 'NotoSansThai-Bold.ttf');

      for (const fontPath of [regularPath, boldPath]) {
        assert.ok(fs.existsSync(fontPath), `Missing preserved font: ${fontPath}`);
        const buf = fs.readFileSync(fontPath);
        assert.ok(buf.length > 100_000, `Unexpectedly small font file (${buf.length} bytes): ${fontPath}`);
        const sfntVersion = buf.readUInt32BE(0);
        assert.equal(
          sfntVersion,
          0x00010000,
          `Expected TrueType sfnt header 0x00010000 in ${fontPath}, got 0x${sfntVersion.toString(16)}`,
        );
      }

      const expectedIcons = [
        { file: 'icon16.png', size: 16 },
        { file: 'icon48.png', size: 48 },
        { file: 'icon128.png', size: 128 },
      ];
      for (const { file, size } of expectedIcons) {
        const iconPath = path.join(PROJECT_ROOT, 'icons', file);
        assert.ok(fs.existsSync(iconPath), `Missing icon: ${iconPath}`);
        const dims = parsePngDimensions(fs.readFileSync(iconPath));
        assert.equal(dims.width, size, `${file} width mismatch`);
        assert.equal(dims.height, size, `${file} height mismatch`);
      }
    },
  );

  it(
    '[F1] extension loads cleanly in headless Chromium with active MV3 service worker and valid extension ID',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let ext = null;
      const webErrors = [];
      try {
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        ext.context.on('weberror', (err) => webErrors.push(err.error()?.message || String(err)));

        assert.match(ext.extensionId, /^[a-p]{32}$/);
        assert.ok(ext.serviceWorker, 'Expected active MV3 service worker');
        assert.ok(
          ext.serviceWorker.url().startsWith(`chrome-extension://${ext.extensionId}/`),
          `Unexpected service worker URL: ${ext.serviceWorker.url()}`,
        );
        assert.deepEqual(webErrors, [], 'Expected zero uncaught extension web errors on startup');
      } finally {
        await ext?.close();
      }
    },
  );

  it(
    '[F1] Side Panel opens directly, loads bundled NotoSansThai 400 and 700 fonts, and makes zero external network requests',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let ext = null;
      try {
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const page = await ext.context.newPage();

        const pageErrors = [];
        const consoleErrors = [];
        const externalRequests = [];

        page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('request', (req) => {
          const url = req.url();
          if (!url.startsWith(`chrome-extension://${ext.extensionId}/`) && !url.startsWith('data:') && !url.startsWith('blob:')) {
            externalRequests.push(url);
          }
        });

        await page.goto(ext.sidePanelUrl, { waitUntil: 'domcontentloaded' });
        const fontCheck = await page.evaluate(async () => {
          await document.fonts.ready;
          const loadedRegular = await document.fonts.load('400 16px NotoSansThai');
          const loadedBold = await document.fonts.load('700 16px NotoSansThai');
          const allFaces = Array.from(document.fonts).map((f) => ({
            family: f.family.replace(/['"]/g, ''),
            weight: String(f.weight),
            status: f.status,
          }));
          return {
            bodyText: document.body?.textContent?.trim() || '',
            regularCount: loadedRegular.length,
            boldCount: loadedBold.length,
            allFaces,
          };
        });

        assert.ok(fontCheck.bodyText.length > 0, 'Side Panel must render visible content');
        assert.ok(fontCheck.regularCount > 0 || fontCheck.allFaces.some((f) => /NotoSansThai/i.test(f.family) && f.status === 'loaded'), 'NotoSansThai 400 must load');
        assert.ok(fontCheck.boldCount > 0 || fontCheck.allFaces.some((f) => /NotoSansThai/i.test(f.family) && f.weight === '700' && f.status === 'loaded'), 'NotoSansThai 700 must load');
        assert.deepEqual(pageErrors, [], `Side Panel pageerror(s): ${pageErrors.join('; ')}`);
        assert.deepEqual(consoleErrors, [], `Side Panel console.error(s): ${consoleErrors.join('; ')}`);
        assert.deepEqual(externalRequests, [], `Unexpected external requests: ${externalRequests.join(', ')}`);
      } finally {
        await ext?.close();
      }
    },
  );
});

describe('Tier 1 — F2 Multi-Provider Settings & Request Construction', () => {
  it(
    '[F2] configures Gemini provider and constructs valid generateContent request with API key and prompts',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'gem-tier1-secret',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
          skipSfx: true,
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.gemini, 4);
        assert.equal(tel.counts.claude, 0);
        assert.equal(tel.counts.openai, 0);

        const call = tel.calls[0];
        assert.match(call.url, /^\/gemini\/v1beta\/models\/gemini-2\.5-flash:generateContent/);
        const hasHeaderKey = call.headers['x-goog-api-key'] === 'gem-tier1-secret';
        const hasQueryKey = call.url.includes('key=gem-tier1-secret');
        assert.ok(hasHeaderKey || hasQueryKey, 'Gemini API key must be passed via x-goog-api-key or ?key=');
        assert.ok(call.systemPrompt.trim().length > 0, 'Gemini request must include systemPrompt');
        assert.ok(call.userPrompt.trim().length > 0, 'Gemini request must include userPrompt');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] configures Claude provider and constructs valid /v1/messages request with x-api-key and model',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'cld-tier1-secret',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-5-sonnet-latest',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.claude, 4);
        const call = tel.calls[0];
        assert.equal(call.url, '/claude/v1/messages');
        assert.equal(call.headers['x-api-key'], 'cld-tier1-secret');
        assert.equal(call.model, 'claude-3-5-sonnet-latest');
        assert.ok(call.systemPrompt.trim().length > 0);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] configures OpenAI-compatible provider and constructs valid /chat/completions request with Bearer token',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'oai-tier1-secret',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.openai, 4);
        const call = tel.calls[0];
        assert.match(call.url, /^\/openai(\/v1)?\/chat\/completions$/);
        assert.equal(call.headers.authorization, 'Bearer oai-tier1-secret');
        assert.equal(call.model, 'gpt-4o-mini');
        assert.ok(call.systemPrompt.trim().length > 0);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] persists provider, API key, baseUrl, model, styleMode, skipSfx, and fontSize across Side Panel reopen',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'persisted-claude-key',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-7-sonnet-latest',
          styleMode: 'fantasy',
          skipSfx: false,
          fontSize: 'large',
        });

        const sp = await ext.reopenSidePanel();
        const toggle = sp.locator('#settings-toggle-btn, button:has-text("ตั้งค่า"), [data-testid="settings-toggle"]').first();
        if ((await toggle.count()) > 0) {
          const providerVisible = await sp.locator('#provider-select, [name="provider"]').first().isVisible().catch(() => false);
          if (!providerVisible) await toggle.click();
        }

        const saved = await sp.evaluate(() => {
          const getVal = (sel) => document.querySelector(sel)?.value ?? null;
          const skipEl = document.querySelector('#skip-sfx-checkbox, [name="skipSfx"]');
          const styleSel = document.querySelector('#style-mode-select, [name="styleMode"]');
          const styleRadio = document.querySelector('input[type="radio"][name="styleMode"]:checked');
          const fontSel = document.querySelector('#font-size-select, [name="fontSize"]');
          const fontSlider = document.querySelector('#font-size-slider, input[type="range"]');
          return {
            provider: getVal('#provider-select, [name="provider"]'),
            apiKey: getVal('#api-key-input, [name="apiKey"]'),
            baseUrl: getVal('#base-url-input, [name="baseUrl"]'),
            model: getVal('#model-input, [name="model"]'),
            styleMode: styleSel?.value ?? styleRadio?.value ?? null,
            skipSfx: skipEl ? Boolean(skipEl.checked) : null,
            fontSize: fontSel?.value ?? fontSlider?.value ?? null,
          };
        });

        assert.equal(saved.provider, 'claude');
        assert.equal(saved.apiKey, 'persisted-claude-key');
        assert.equal(saved.baseUrl, `${srv.baseUrl}/claude`);
        assert.equal(saved.model, 'claude-3-7-sonnet-latest');
        assert.equal(saved.styleMode, 'fantasy');
        assert.equal(saved.skipSfx, false);
        assert.ok(saved.fontSize === 'large' || saved.fontSize === '1.2', `Unexpected persisted fontSize: ${saved.fontSize}`);

        // Close settings drawer if covering translate button, then translate to verify live execution
        const translateVisible = await sp.locator('#translate-btn, button:has-text("แปลหน้านี้")').first().isVisible().catch(() => false);
        if (!translateVisible && (await toggle.count()) > 0) {
          await toggle.click();
        }
        await ext.triggerTranslate({ waitForIdle: true });
        const tel = srv.getTelemetry();
        assert.equal(tel.counts.claude, 4);
        assert.equal(tel.calls[0].headers['x-api-key'], 'persisted-claude-key');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] normalizes trailing slash in baseUrl without producing double-slash 404 errors',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'slash-norm-key',
          baseUrl: `${srv.baseUrl}/openai/`,
          model: 'gpt-4o-mini',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.openai, 4);
        assert.match(tel.calls[0].url, /^\/openai(\/v1)?\/chat\/completions$/);
        assert.ok(!tel.calls[0].url.includes('//'), `URL must not contain double slash: ${tel.calls[0].url}`);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});
