import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  buildCsvContent,
  FIVE_HOURS_MS,
  getDefaultAntigravityDir,
  loadPluginSettings,
  savePluginSettings,
  scanUsage,
} from './estimator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR =
  process.env.PLUGIN_DATA ||
  process.env.ANTIGRAVITY_PLUGIN_DATA ||
  join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-usage-estimator');
const SETTINGS_PATH = join(DATA_DIR, 'settings.json');

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const app = new SidecarApp();

for (const [route, [fileName, contentType]] of Object.entries(STATIC_FILES)) {
  app.page(route, () => new Response(readFileSync(join(__dirname, fileName), 'utf8'), { contentType }));
}

function resolveWindowRange(settings) {
  const now = Date.now();
  const mode = settings.windowMode === 'reset' ? 'reset' : 'rolling';
  if (mode === 'reset' && Number.isFinite(settings.resetTimestampMs)) {
    let resetMs = settings.resetTimestampMs;
    // 若用户设置的重置时间已过期超过 5 小时，自动提示或按最近一轮对齐，同时保留原始设定便于用户调整
    return {
      windowMode: 'reset',
      resetTimestampMs: resetMs,
      windowStartMs: resetMs - FIVE_HOURS_MS,
      windowEndMs: resetMs,
    };
  }
  return {
    windowMode: 'rolling',
    resetTimestampMs: null,
    windowStartMs: now - FIVE_HOURS_MS,
    windowEndMs: now,
  };
}

function buildPayload(overrides = {}) {
  const saved = loadPluginSettings(SETTINGS_PATH);
  const settings = {
    rootDir: saved.rootDir || getDefaultAntigravityDir(),
    modelPrices: saved.modelPrices || {},
    windowMode: saved.windowMode || 'rolling',
    resetTimestampMs: saved.resetTimestampMs ?? null,
    actualUsageText: saved.actualUsageText ?? '',
    ...overrides,
  };

  const windowRange = resolveWindowRange(settings);
  const scanResult = scanUsage({
    rootDir: settings.rootDir,
    windowStartMs: windowRange.windowStartMs,
    windowEndMs: windowRange.windowEndMs,
    modelPrices: settings.modelPrices,
  });

  return {
    settings: {
      rootDir: settings.rootDir,
      modelPrices: scanResult.effectiveModelPrices,
      windowMode: windowRange.windowMode,
      resetTimestampMs: windowRange.resetTimestampMs,
      actualUsageText: settings.actualUsageText,
    },
    scanResult,
  };
}

app.api('/api/usage', () => buildPayload(), 'GET');

app.api('/api/settings', (data) => {
  const saved = loadPluginSettings(SETTINGS_PATH);
  const next = {
    rootDir: typeof data.rootDir === 'string' && data.rootDir.trim() ? data.rootDir.trim() : (saved.rootDir || getDefaultAntigravityDir()),
    modelPrices: data.modelPrices && typeof data.modelPrices === 'object' ? data.modelPrices : (saved.modelPrices || {}),
    windowMode: data.windowMode === 'reset' ? 'reset' : 'rolling',
    resetTimestampMs: Number.isFinite(Number(data.resetTimestampMs)) && data.resetTimestampMs !== null && data.resetTimestampMs !== ''
      ? Number(data.resetTimestampMs)
      : null,
    actualUsageText: typeof data.actualUsageText === 'string' ? data.actualUsageText : (saved.actualUsageText ?? ''),
  };
  savePluginSettings(SETTINGS_PATH, next);
  return buildPayload(next);
}, 'POST');

app.api('/api/export-csv', (data) => {
  const scope = data.scope === 'window' ? 'window' : 'all';
  const includeTitle = Boolean(data.includeTitle);
  const { settings, scanResult } = buildPayload();
  const actualNum = settings.actualUsageText !== '' && Number.isFinite(Number(settings.actualUsageText))
    ? Number(settings.actualUsageText)
    : null;
  const csv = buildCsvContent(scanResult, {
    scope,
    includeTitle,
    actualUsage: scope === 'window' ? actualNum : null,
  });

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const fileName = `antigravity_usage_${scope}_${stamp}.csv`;

  if (data.saveToDownloads) {
    const downloadsDir = join(homedir(), 'Downloads');
    mkdirSync(downloadsDir, { recursive: true });
    const outPath = join(downloadsDir, fileName);
    writeFileSync(outPath, `\uFEFF${csv}`, 'utf8');
    return { fileName, savedPath: outPath, csv };
  }

  return { fileName, csv };
}, 'POST');

app.run();
