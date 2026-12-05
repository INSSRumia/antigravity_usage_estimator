import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  buildCalibrationCsv,
  buildCalibrationJson,
  buildCsvContent,
  createQuotaRecord,
  FIVE_HOURS_MS,
  getDefaultAntigravityDir,
  loadPluginSettings,
  loadQuotaRecords,
  PLAN_TIERS,
  savePluginSettings,
  saveQuotaRecords,
  scanUsage,
  SEVEN_DAYS_MS,
} from './estimator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..', '..');
const DATA_DIR =
  process.env.PLUGIN_DATA ||
  process.env.ANTIGRAVITY_PLUGIN_DATA ||
  join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-usage-estimator');
const SETTINGS_PATH = join(DATA_DIR, 'settings.json');
const RECORDS_PATH = join(DATA_DIR, 'quota_records.json');

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const app = new SidecarApp();

for (const [route, [fileName, contentType]] of Object.entries(STATIC_FILES)) {
  app.page(route, () => new Response(readFileSync(join(__dirname, fileName), 'utf8'), { contentType }));
}

function getPluginVersion() {
  try {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    return manifest.version || '1.2.0';
  } catch {
    return '1.2.0';
  }
}

function emptyTierPrices() {
  return {
    standard_pro: { fiveHour: {}, weekly: {} },
    budget_pro: { fiveHour: {}, weekly: {} },
  };
}

function normalizeSettings(raw) {
  const saved = raw && typeof raw === 'object' ? raw : {};
  const tierPrices = emptyTierPrices();

  if (saved.tierPrices && typeof saved.tierPrices === 'object') {
    for (const tierId of ['standard_pro', 'budget_pro']) {
      const srcTier = saved.tierPrices[tierId];
      if (srcTier && typeof srcTier === 'object') {
        if (srcTier.fiveHour && typeof srcTier.fiveHour === 'object') {
          tierPrices[tierId].fiveHour = { ...srcTier.fiveHour };
        }
        if (srcTier.weekly && typeof srcTier.weekly === 'object') {
          tierPrices[tierId].weekly = { ...srcTier.weekly };
        }
      }
    }
  } else if (saved.modelPrices && typeof saved.modelPrices === 'object') {
    tierPrices.standard_pro.fiveHour = { ...saved.modelPrices };
  }

  const planTier = PLAN_TIERS[saved.planTier] ? saved.planTier : 'standard_pro';
  const parseTs = (v) =>
    v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;

  return {
    rootDir: typeof saved.rootDir === 'string' && saved.rootDir.trim() ? saved.rootDir.trim() : getDefaultAntigravityDir(),
    planTier,
    tierPrices,
    windowMode: saved.windowMode === 'reset' ? 'reset' : 'rolling',
    resetTimestampMs: parseTs(saved.resetTimestampMs),
    actualUsageText: typeof saved.actualUsageText === 'string' ? saved.actualUsageText : '',
    weeklyMode: saved.weeklyMode === 'reset' ? 'reset' : 'rolling',
    weeklyResetTimestampMs: parseTs(saved.weeklyResetTimestampMs),
    weeklyActualUsageText: typeof saved.weeklyActualUsageText === 'string' ? saved.weeklyActualUsageText : '',
    allScopePricingKind: saved.allScopePricingKind === 'weekly' ? 'weekly' : 'fiveHour',
  };
}

function resolveRange(mode, resetTsMs, durationMs) {
  const now = Date.now();
  if (mode === 'reset' && Number.isFinite(resetTsMs)) {
    return {
      mode: 'reset',
      resetTimestampMs: resetTsMs,
      startMs: resetTsMs - durationMs,
      endMs: resetTsMs,
    };
  }
  return {
    mode: 'rolling',
    resetTimestampMs: null,
    startMs: now - durationMs,
    endMs: now,
  };
}

function buildPayload(overrides = null) {
  const saved = normalizeSettings(loadPluginSettings(SETTINGS_PATH));
  const settings = overrides ? normalizeSettings({ ...saved, ...overrides }) : saved;

  const fhRange = resolveRange(settings.windowMode, settings.resetTimestampMs, FIVE_HOURS_MS);
  const wkRange = resolveRange(settings.weeklyMode, settings.weeklyResetTimestampMs, SEVEN_DAYS_MS);
  const activeTierPrices = settings.tierPrices[settings.planTier] || settings.tierPrices.standard_pro;

  const scanResult = scanUsage({
    rootDir: settings.rootDir,
    windowStartMs: fhRange.startMs,
    windowEndMs: fhRange.endMs,
    weeklyStartMs: wkRange.startMs,
    weeklyEndMs: wkRange.endMs,
    planTier: settings.planTier,
    fiveHourPrices: activeTierPrices.fiveHour,
    weeklyPrices: activeTierPrices.weekly,
    allScopePricingKind: settings.allScopePricingKind,
  });

  const records = loadQuotaRecords(RECORDS_PATH);

  return {
    settings: {
      rootDir: settings.rootDir,
      planTier: settings.planTier,
      tierPrices: settings.tierPrices,
      fiveHourPrices: scanResult.effectiveFiveHourPrices,
      weeklyPrices: scanResult.effectiveWeeklyPrices,
      windowMode: fhRange.mode,
      resetTimestampMs: fhRange.resetTimestampMs,
      actualUsageText: settings.actualUsageText,
      weeklyMode: wkRange.mode,
      weeklyResetTimestampMs: wkRange.resetTimestampMs,
      weeklyActualUsageText: settings.weeklyActualUsageText,
      allScopePricingKind: settings.allScopePricingKind,
    },
    scanResult,
    records,
  };
}

function makeTimestampSuffix() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

app.api('/api/usage', () => buildPayload(), 'GET');

app.api('/api/settings', (data) => {
  const current = normalizeSettings(loadPluginSettings(SETTINGS_PATH));
  const next = normalizeSettings({ ...current, ...(data && typeof data === 'object' ? data : {}) });

  const targetTier = next.planTier;
  if (data?.fiveHourPrices && typeof data.fiveHourPrices === 'object') {
    next.tierPrices[targetTier].fiveHour = { ...data.fiveHourPrices };
  }
  if (data?.weeklyPrices && typeof data.weeklyPrices === 'object') {
    next.tierPrices[targetTier].weekly = { ...data.weeklyPrices };
  }

  savePluginSettings(SETTINGS_PATH, next);
  return buildPayload(next);
}, 'POST');

app.api('/api/records/preview', (data) => {
  const settings = normalizeSettings(loadPluginSettings(SETTINGS_PATH));
  const recordedAtMs = Number.isFinite(Number(data?.recordedAtMs)) && data.recordedAtMs !== '' && data.recordedAtMs !== null
    ? Number(data.recordedAtMs)
    : Date.now();
  const fhResetMs = Number.isFinite(Number(data?.fiveHourResetMs)) && data.fiveHourResetMs !== '' && data.fiveHourResetMs !== null
    ? Number(data.fiveHourResetMs)
    : recordedAtMs;
  const wkResetMs = Number.isFinite(Number(data?.weeklyResetMs)) && data.weeklyResetMs !== '' && data.weeklyResetMs !== null
    ? Number(data.weeklyResetMs)
    : recordedAtMs;

  const preview = createQuotaRecord({
    id: 'preview',
    rootDir: settings.rootDir,
    planTier: PLAN_TIERS[data?.planTier] ? data.planTier : settings.planTier,
    fiveHourResetMs: fhResetMs,
    fiveHourRemaining: data?.fiveHourRemaining,
    weeklyResetMs: wkResetMs,
    weeklyRemaining: data?.weeklyRemaining,
    note: data?.note || '',
    recordedAtMs,
  });
  return { preview };
}, 'POST');

app.api('/api/records', (data) => {
  const settings = normalizeSettings(loadPluginSettings(SETTINGS_PATH));
  const recordedAtMs = Number.isFinite(Number(data?.recordedAtMs)) && data.recordedAtMs !== '' && data.recordedAtMs !== null
    ? Number(data.recordedAtMs)
    : Date.now();
  const fhResetMs = Number.isFinite(Number(data?.fiveHourResetMs)) && data.fiveHourResetMs !== '' && data.fiveHourResetMs !== null
    ? Number(data.fiveHourResetMs)
    : null;
  const wkResetMs = Number.isFinite(Number(data?.weeklyResetMs)) && data.weeklyResetMs !== '' && data.weeklyResetMs !== null
    ? Number(data.weeklyResetMs)
    : null;

  if (!fhResetMs || !wkResetMs) {
    throw new Error('请填写完整的五小时重置时间与周重置时间。');
  }

  const record = createQuotaRecord({
    rootDir: settings.rootDir,
    planTier: PLAN_TIERS[data?.planTier] ? data.planTier : settings.planTier,
    fiveHourResetMs: fhResetMs,
    fiveHourRemaining: data?.fiveHourRemaining,
    weeklyResetMs: wkResetMs,
    weeklyRemaining: data?.weeklyRemaining,
    note: data?.note || '',
    recordedAtMs,
  });

  const existing = loadQuotaRecords(RECORDS_PATH);
  const updated = [record, ...existing];
  saveQuotaRecords(RECORDS_PATH, updated);
  return { record, records: updated };
}, 'POST');

app.api('/api/records/delete', (data) => {
  const existing = loadQuotaRecords(RECORDS_PATH);
  const updated = data?.clearAll
    ? []
    : existing.filter((r) => r.id !== data?.id);
  saveQuotaRecords(RECORDS_PATH, updated);
  return { records: updated };
}, 'POST');

app.api('/api/records/export', (data) => {
  const format = data?.format === 'csv' ? 'csv' : 'json';
  const records = loadQuotaRecords(RECORDS_PATH);
  if (records.length === 0) {
    throw new Error('暂无额度记录可导出，请先添加至少一条记录。');
  }

  const stamp = makeTimestampSuffix();
  const fileName = `antigravity_quota_records_${stamp}.${format}`;
  const content = format === 'csv'
    ? buildCalibrationCsv(records)
    : buildCalibrationJson(records, getPluginVersion());

  if (data?.saveToDownloads) {
    const downloadsDir = join(homedir(), 'Downloads');
    mkdirSync(downloadsDir, { recursive: true });
    const outPath = join(downloadsDir, fileName);
    const body = format === 'csv' ? `\uFEFF${content}` : content;
    writeFileSync(outPath, body, 'utf8');
    return { fileName, savedPath: outPath, content, format };
  }

  return { fileName, content, format };
}, 'POST');

app.api('/api/export-csv', (data) => {
  const scope = data.scope === 'window'
    ? 'window'
    : data.scope === 'weekly'
      ? 'weekly'
      : 'all';
  const includeTitle = Boolean(data.includeTitle);
  const { settings, scanResult } = buildPayload();

  let actualNum = null;
  if (scope === 'window' && settings.actualUsageText !== '' && Number.isFinite(Number(settings.actualUsageText))) {
    actualNum = Number(settings.actualUsageText);
  } else if (scope === 'weekly' && settings.weeklyActualUsageText !== '' && Number.isFinite(Number(settings.weeklyActualUsageText))) {
    actualNum = Number(settings.weeklyActualUsageText);
  }

  const csv = buildCsvContent(scanResult, {
    scope,
    includeTitle,
    actualUsage: actualNum,
  });

  const fileName = `antigravity_usage_${scope}_${makeTimestampSuffix()}.csv`;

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
