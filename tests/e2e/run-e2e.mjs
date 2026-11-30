#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, resolveChromiumExecutable } from './helpers/extensionRunner.mjs';

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(E2E_DIR, '..', '..');

const TIER_ORDER = ['smoke', '1', '2', '3', '4'];

function classifyE2eFile(fileName) {
  if (fileName === 'smoke-infra.test.mjs') return 'smoke';
  const match = fileName.match(/^tier([1-4])-.*\.e2e\.mjs$/);
  return match ? match[1] : null;
}

function discoverE2eFiles() {
  const entries = fs.readdirSync(E2E_DIR, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const tier = classifyE2eFile(entry.name);
    if (!tier) continue;
    files.push({
      tier,
      fileName: entry.name,
      filePath: path.join(E2E_DIR, entry.name),
    });
  }
  files.sort((a, b) => {
    const tierDiff = TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier);
    if (tierDiff !== 0) return tierDiff;
    return a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0;
  });
  return files;
}

function discoverSupportMjsFiles() {
  const result = [path.join(E2E_DIR, 'run-e2e.mjs')];
  for (const subDir of ['fixtures', 'helpers']) {
    const dirPath = path.join(E2E_DIR, subDir);
    if (!fs.existsSync(dirPath)) continue;
    const items = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.mjs'))
      .map((d) => path.join(dirPath, d.name))
      .sort();
    result.push(...items);
  }
  return result;
}

function parseQuotedString(code, startIdx) {
  const quote = code[startIdx];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  let out = '';
  let i = startIdx + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') {
      const next = code[i + 1];
      if (next !== undefined) {
        out += next === 'n' ? ' ' : next;
        i += 2;
        continue;
      }
    }
    if (quote === '`' && ch === '$' && code[i + 1] === '{') {
      // Preserve template expression placeholder cleanly
      let depth = 1;
      let j = i + 2;
      while (j < code.length && depth > 0) {
        if (code[j] === '{') depth += 1;
        else if (code[j] === '}') depth -= 1;
        j += 1;
      }
      out += code.slice(i, j);
      i = j;
      continue;
    }
    if (ch === quote) {
      return { value: out, endIdx: i + 1 };
    }
    out += ch;
    i += 1;
  }
  return null;
}

function parseTestStructure(code) {
  const items = [];
  let braceDepth = 0;
  let i = 0;
  let prevNonWs = '';

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    // Skip line comments
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? code.length : nl + 1;
      continue;
    }

    // Skip block comments
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }

    // Skip standalone strings/templates
    if (ch === "'" || ch === '"' || ch === '`') {
      const parsed = parseQuotedString(code, i);
      i = parsed ? parsed.endIdx : i + 1;
      prevNonWs = ch;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      prevNonWs = ch;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      prevNonWs = ch;
      i += 1;
      continue;
    }

    // Match describe(...) / it(...) / test(...)
    if (/[A-Za-z_$]/.test(ch) && prevNonWs !== '.') {
      let endIdent = i + 1;
      while (endIdent < code.length && /[A-Za-z0-9_$]/.test(code[endIdent])) {
        endIdent += 1;
      }
      const ident = code.slice(i, endIdent);
      if (ident === 'describe' || ident === 'it' || ident === 'test') {
        let cursor = endIdent;
        while (cursor < code.length && /\s/.test(code[cursor])) cursor += 1;
        if (code[cursor] === '(') {
          cursor += 1;
          while (cursor < code.length && /\s/.test(code[cursor])) cursor += 1;
          const title = parseQuotedString(code, cursor);
          if (title) {
            items.push({
              kind: ident === 'describe' ? 'suite' : 'test',
              name: title.value,
              depth: braceDepth,
            });
            i = title.endIdx;
            prevNonWs = title.value.slice(-1) || '(';
            continue;
          }
        }
      }
      prevNonWs = code[endIdent - 1];
      i = endIdent;
      continue;
    }

    if (!/\s/.test(ch)) {
      prevNonWs = ch;
    }
    i += 1;
  }

  return items;
}

function printUsage() {
  console.log(`Thai Manga Translator E2E Test Runner

Usage:
  node tests/e2e/run-e2e.mjs [options]

Options:
  --tier=<tiers>   Select tiers to run/list: 1, 2, 3, 4, smoke, all (default: all -> Tiers 1-4)
                   Supports comma-separated values, e.g. --tier=3,4
  --list           Discover matching test files and list suites/tests without executing Chromium
  --check          Run syntax checks (node --check), validate manifest.json, and verify Playwright/Chromium
  -h, --help       Show this help message
`);
}

function parseTierTokens(rawValue) {
  if (!rawValue || !rawValue.trim()) {
    throw new Error('Missing value for --tier');
  }
  const selected = new Set();
  const tokens = rawValue.split(',').map((t) => t.trim().toLowerCase());
  for (const tok of tokens) {
    if (!tok) {
      throw new Error(`Invalid empty tier token in --tier=${rawValue}`);
    }
    if (tok === 'all') {
      selected.add('1');
      selected.add('2');
      selected.add('3');
      selected.add('4');
    } else if (tok === 'smoke' || tok === '1' || tok === '2' || tok === '3' || tok === '4') {
      selected.add(tok);
    } else {
      throw new Error(`Unknown tier "${tok}". Expected one of: 1, 2, 3, 4, smoke, all`);
    }
  }
  return Array.from(selected).sort((a, b) => TIER_ORDER.indexOf(a) - TIER_ORDER.indexOf(b));
}

function parseArgs(argv) {
  let list = false;
  let check = false;
  let help = false;
  let rawTier = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') {
      list = true;
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('--tier=')) {
      rawTier = arg.slice('--tier='.length);
    } else if (arg === '--tier') {
      if (i + 1 >= argv.length) {
        throw new Error('Missing value after --tier');
      }
      rawTier = argv[++i];
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  const explicitTier = rawTier !== null;
  const tiers = explicitTier ? parseTierTokens(rawTier) : list ? [...TIER_ORDER] : ['1', '2', '3', '4'];

  return { list, check, help, explicitTier, tiers };
}

function filterFilesByTiers(allFiles, tiers) {
  const tierSet = new Set(tiers);
  return allFiles.filter((f) => tierSet.has(f.tier));
}

function findMissingExplicitTiers(allFiles, tiers) {
  const present = new Set(allFiles.map((f) => f.tier));
  return tiers.filter((t) => !present.has(t));
}

function printDiscoveredSuitesAndTests(files) {
  let suiteCount = 0;
  let testCount = 0;
  for (const file of files) {
    const relPath = path.relative(PROJECT_ROOT, file.filePath);
    const code = fs.readFileSync(file.filePath, 'utf8');
    const items = parseTestStructure(code);
    console.log(`\n[Tier ${file.tier}] ${relPath}`);
    if (items.length === 0) {
      console.log('  (no describe/it blocks parsed)');
      continue;
    }
    for (const item of items) {
      const indent = '  '.repeat(Math.min(4, item.depth + 1));
      if (item.kind === 'suite') {
        suiteCount += 1;
        console.log(`${indent}suite: ${item.name}`);
      } else {
        testCount += 1;
        console.log(`${indent}- test: ${item.name}`);
      }
    }
  }
  console.log(`\nDiscovered ${files.length} file(s), ${suiteCount} suite(s), ${testCount} test(s).`);
}

async function runCheckMode(allFiles, selectedFiles, { explicitTier, tiers }) {
  let ok = true;

  if (explicitTier) {
    const missing = findMissingExplicitTiers(allFiles, tiers);
    if (missing.length > 0) {
      console.error(`Error: no E2E files found for requested tier(s): ${missing.join(', ')}`);
      ok = false;
    }
  }

  // 1. Syntax check across fixtures, helpers, runner, and all discovered test files
  const syntaxTargets = [
    ...discoverSupportMjsFiles(),
    ...allFiles.map((f) => f.filePath),
  ];
  console.log(`Checking syntax of ${syntaxTargets.length} E2E .mjs file(s)...`);
  for (const target of syntaxTargets) {
    const res = spawnSync(process.execPath, ['--check', target], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
    });
    const rel = path.relative(PROJECT_ROOT, target);
    if (res.status !== 0) {
      ok = false;
      console.error(`  FAIL syntax: ${rel}\n${res.stderr || res.stdout}`);
    } else {
      console.log(`  OK   syntax: ${rel}`);
    }
  }

  // 2. manifest.json validation
  const manifestPath = path.join(PROJECT_ROOT, 'manifest.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.manifest_version !== 3) {
      throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
    }
    const spRel = String(manifest?.side_panel?.default_path || '').replace(/^\/+/, '');
    if (!spRel || !fs.existsSync(path.join(PROJECT_ROOT, spRel))) {
      throw new Error(`side_panel.default_path not found: ${spRel || '(empty)'}`);
    }
    const bgRel = String(manifest?.background?.service_worker || '').replace(/^\/+/, '');
    if (!bgRel || !fs.existsSync(path.join(PROJECT_ROOT, bgRel))) {
      throw new Error(`background.service_worker not found: ${bgRel || '(empty)'}`);
    }
    console.log(`  OK   manifest.json: MV3 valid (${manifest.name} v${manifest.version})`);
  } catch (err) {
    ok = false;
    console.error(`  FAIL manifest.json: ${err.message}`);
  }

  // 3. Playwright & Chromium availability
  try {
    const pw = await loadPlaywright({ projectRoot: PROJECT_ROOT });
    const execPath = resolveChromiumExecutable({ playwrightChromium: pw.chromium });
    if (!execPath || !fs.existsSync(execPath)) {
      throw new Error('Full Chromium executable not found (excluding headless_shell)');
    }
    console.log(`  OK   Playwright & Chromium: ${execPath}`);
  } catch (err) {
    ok = false;
    console.error(`  FAIL Playwright/Chromium: ${err.message}`);
  }

  // 4. Print discovered suites/tests (no execution or fake pass results)
  printDiscoveredSuitesAndTests(selectedFiles);

  if (!ok) {
    process.exitCode = 1;
  }
}

function runSuitesSequentially(files) {
  const results = [];
  for (const file of files) {
    const rel = path.relative(PROJECT_ROOT, file.filePath);
    console.log(`\n=== Running [Tier ${file.tier}] ${rel} ===`);
    const startedAt = Date.now();
    const res = spawnSync(process.execPath, ['--test', file.filePath], {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
    });
    const durationMs = Date.now() - startedAt;
    const passed = res.status === 0;
    results.push({ file, rel, passed, status: res.status ?? 1, durationMs });
    if (!passed) {
      console.error(`=== FAILED [Tier ${file.tier}] ${rel} (exit ${res.status}) ===`);
    } else {
      console.log(`=== PASSED [Tier ${file.tier}] ${rel} (${durationMs}ms) ===`);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log('\n=== E2E Runner Summary ===');
  for (const r of results) {
    console.log(`  ${r.passed ? 'PASS' : 'FAIL'}  [Tier ${r.file.tier}] ${r.rel} (${r.durationMs}ms)`);
  }
  console.log(`Total files: ${results.length}, Passed: ${passedCount}, Failed: ${failedCount}`);
  return failedCount === 0;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Argument error: ${err.message}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    printUsage();
    return;
  }

  const allFiles = discoverE2eFiles();
  const selectedFiles = filterFilesByTiers(allFiles, opts.tiers);

  if (opts.check) {
    await runCheckMode(allFiles, selectedFiles, opts);
    return;
  }

  if (opts.list) {
    if (opts.explicitTier) {
      const missing = findMissingExplicitTiers(allFiles, opts.tiers);
      if (missing.length > 0) {
        console.error(`Error: no E2E files found for requested tier(s): ${missing.join(', ')}`);
        process.exitCode = 1;
        return;
      }
    }
    printDiscoveredSuitesAndTests(selectedFiles);
    return;
  }

  if (opts.explicitTier) {
    const missing = findMissingExplicitTiers(allFiles, opts.tiers);
    if (missing.length > 0) {
      console.error(`Error: no E2E files found for requested tier(s): ${missing.join(', ')}`);
      process.exitCode = 1;
      return;
    }
  }

  if (selectedFiles.length === 0) {
    console.error(`Error: no matching E2E test files found in ${E2E_DIR} for tiers: ${opts.tiers.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const allPassed = runSuitesSequentially(selectedFiles);
  if (!allPassed) {
    process.exitCode = 1;
  }
}

await main();
