import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const TOKENS_PER_MILLION = 1_000_000;

export const PLAN_TIERS = Object.freeze({
  standard_pro: Object.freeze({
    id: 'standard_pro',
    label: '正价 Pro',
    fiveHourDefaults: Object.freeze({
      Neon: Object.freeze({ miss: 20, hit: 0.2, output: 20 }),
      Hydrogen: Object.freeze({ miss: 10, hit: 0.1, output: 10 }),
    }),
    weeklyDefaults: Object.freeze({}),
  }),
  budget_pro: Object.freeze({
    id: 'budget_pro',
    label: '低价 Pro',
    fiveHourDefaults: Object.freeze({
      Neon: Object.freeze({ miss: 40, hit: 0.4, output: 40 }),
      Hydrogen: Object.freeze({ miss: 20, hit: 0.2, output: 20 }),
    }),
    weeklyDefaults: Object.freeze({}),
  }),
});

export function getDefaultAntigravityDir() {
  return join(homedir(), '.gemini', 'antigravity');
}

export function resolveBrainAndAnnotations(rootDir) {
  const normalized = resolve(rootDir || getDefaultAntigravityDir());
  const brainSub = join(normalized, 'brain');
  if (existsSync(brainSub)) {
    const annSub = join(normalized, 'annotations');
    return {
      brainDir: brainSub,
      annotationsDir: existsSync(annSub) ? annSub : null,
    };
  }
  if (basename(normalized).toLowerCase() === 'brain') {
    const parent = dirname(normalized);
    const annSibling = join(parent, 'annotations');
    return {
      brainDir: normalized,
      annotationsDir: existsSync(annSibling) ? annSibling : null,
    };
  }
  return { brainDir: normalized, annotationsDir: null };
}

export function classifyModelFamily(modelName) {
  if (!modelName || typeof modelName !== 'string') return '未知模型';
  const trimmed = modelName.trim();
  if (!trimmed) return '未知模型';
  const lower = trimmed.toLowerCase();
  if (lower.includes('neon')) return 'Neon';
  if (lower.includes('hydrogen')) return 'Hydrogen';
  if (lower.includes('carbon')) return 'Carbon';
  if (lower.includes('flash')) return 'Flash';
  return trimmed.replace(/-(high|medium|low|minimal|lite)$/i, '');
}

function toNonNegNumber(val) {
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function getDefaultPricingFor(planTier, windowKind, family) {
  const tier = PLAN_TIERS[planTier] || PLAN_TIERS.standard_pro;
  const table = windowKind === 'weekly' ? tier.weeklyDefaults : tier.fiveHourDefaults;
  const preset = table[family];
  if (preset) {
    return { miss: preset.miss, hit: preset.hit, output: preset.output, configured: true };
  }
  return { miss: 0, hit: 0, output: 0, configured: false };
}

export function getEffectivePricing(family, userPrices = {}, planTier = 'standard_pro', windowKind = 'fiveHour') {
  const custom = userPrices?.[family];
  if (custom && typeof custom === 'object') {
    const miss = toNonNegNumber(custom.miss);
    const hit = toNonNegNumber(custom.hit);
    const output = toNonNegNumber(custom.output);
    if (miss !== null && hit !== null && output !== null) {
      const hasDefault = Boolean((PLAN_TIERS[planTier]?.[windowKind === 'weekly' ? 'weeklyDefaults' : 'fiveHourDefaults'])?.[family]);
      const configured = custom.configured === true || hasDefault || miss > 0 || hit > 0 || output > 0;
      return { miss, hit, output, configured };
    }
  }
  return getDefaultPricingFor(planTier, windowKind, family);
}

export function unescapePbtxtString(raw) {
  if (!raw || !raw.includes('\\')) return raw || '';
  const bytes = [];
  let out = '';
  const flushBytes = () => {
    if (bytes.length > 0) {
      out += Buffer.from(bytes).toString('utf8');
      bytes.length = 0;
    }
  };
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\' || i + 1 >= raw.length) {
      flushBytes();
      out += raw[i];
      continue;
    }
    const next = raw[++i];
    if (next >= '0' && next <= '7') {
      let val = next.charCodeAt(0) - 48;
      for (let k = 0; k < 2 && i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7'; k++) {
        val = val * 8 + (raw[++i].charCodeAt(0) - 48);
      }
      bytes.push(val);
      continue;
    }
    flushBytes();
    if (next === '"') out += '"';
    else if (next === '\\') out += '\\';
    else if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'u' && i + 4 < raw.length) {
      const hex = raw.slice(i + 1, i + 5);
      const code = Number.parseInt(hex, 16);
      if (!Number.isNaN(code)) {
        out += String.fromCharCode(code);
        i += 4;
      } else {
        out += 'u';
      }
    } else {
      out += next;
    }
  }
  flushBytes();
  return out;
}

export function loadAnnotationTitles(annotationsDir) {
  const map = new Map();
  if (!annotationsDir || !existsSync(annotationsDir)) return map;
  let entries;
  try {
    entries = readdirSync(annotationsDir, { withFileTypes: true });
  } catch {
    return map;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pbtxt')) continue;
    try {
      const text = readFileSync(join(annotationsDir, entry.name), 'utf8');
      const m = /title:"((?:[^"\\]|\\.)*)"/.exec(text);
      if (m) {
        const title = unescapePbtxtString(m[1]).trim();
        if (title) {
          map.set(entry.name.slice(0, -6), title);
        }
      }
    } catch {
      // ignore individual unreadable files
    }
  }
  return map;
}

function firstNonEmptyLineTruncated(text, maxLen) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.length <= maxLen ? trimmed : `${trimmed.slice(0, maxLen)}...`;
  }
  return null;
}

export function extractUserPreview(content) {
  if (!content) return null;
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
  return firstNonEmptyLineTruncated(m ? m[1] : content, 60);
}

export function extractSubagentInfo(content) {
  if (!content) return { parentId: null, taskPreview: null };
  const sm = /sender=([0-9a-fA-F-]{36})/.exec(content);
  if (!sm) return { parentId: null, taskPreview: null };
  const cm = /content=([\s\S]*)/.exec(content);
  return {
    parentId: sm[1],
    taskPreview: cm ? firstNonEmptyLineTruncated(cm[1], 40) : null,
  };
}

function findTranscriptFiles(brainDir) {
  const results = [];
  if (!existsSync(brainDir)) return results;
  const stack = [brainDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name === 'transcript.jsonl') {
        results.push(full);
      }
    }
  }
  return results;
}

function addTokenBucket(map, family, miss, hit, output, steps = 1) {
  let b = map.get(family);
  if (!b) {
    b = { family, miss: 0, hit: 0, output: 0, steps: 0 };
    map.set(family, b);
  }
  b.miss += miss;
  b.hit += hit;
  b.output += output;
  b.steps += steps;
}

function toPositiveInt(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

function parseTranscriptFile(brainDir, filePath, fiveHourRange, weeklyRange) {
  const rel = relative(brainDir, filePath);
  const parts = rel.split(sep).filter(Boolean);
  const conversationId = parts.length >= 2 ? parts[0] : basename(dirname(filePath));

  let rawText = '';
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch {
    rawText = '';
  }

  const allByFamily = new Map();
  const fiveHourByFamily = new Map();
  const weeklyByFamily = new Map();
  const models = [];
  const modelSet = new Set();

  let allMiss = 0, allHit = 0, allOut = 0, allSteps = 0;
  let fhMiss = 0, fhHit = 0, fhOut = 0, fhSteps = 0, fhMaxTsMs = 0;
  let wkMiss = 0, wkHit = 0, wkOut = 0, wkSteps = 0, wkMaxTsMs = 0;
  let maxTsMs = 0;
  let lastModelName = '';
  let userPreview = null;
  let parentId = null;
  let taskPreview = null;

  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;

    allSteps++;
    const miss = toPositiveInt(obj.input_tokens);
    const hit = toPositiveInt(obj.cache_read_tokens);
    const output = toPositiveInt(obj.output_tokens);

    if (typeof obj.model === 'string' && obj.model.trim()) {
      lastModelName = obj.model.trim();
      if (!modelSet.has(lastModelName)) {
        modelSet.add(lastModelName);
        models.push(lastModelName);
      }
    }

    const tsMs = typeof obj.created_at === 'string' ? Date.parse(obj.created_at) : NaN;
    if (Number.isFinite(tsMs) && tsMs > maxTsMs) {
      maxTsMs = tsMs;
    }

    const family = classifyModelFamily(lastModelName);
    if (miss > 0 || hit > 0 || output > 0) {
      allMiss += miss;
      allHit += hit;
      allOut += output;
      addTokenBucket(allByFamily, family, miss, hit, output, 1);
    }

    if (Number.isFinite(tsMs) && tsMs >= fiveHourRange.startMs && tsMs <= fiveHourRange.endMs) {
      fhSteps++;
      if (tsMs > fhMaxTsMs) fhMaxTsMs = tsMs;
      if (miss > 0 || hit > 0 || output > 0) {
        fhMiss += miss;
        fhHit += hit;
        fhOut += output;
        addTokenBucket(fiveHourByFamily, family, miss, hit, output, 1);
      }
    }

    if (Number.isFinite(tsMs) && tsMs >= weeklyRange.startMs && tsMs <= weeklyRange.endMs) {
      wkSteps++;
      if (tsMs > wkMaxTsMs) wkMaxTsMs = tsMs;
      if (miss > 0 || hit > 0 || output > 0) {
        wkMiss += miss;
        wkHit += hit;
        wkOut += output;
        addTokenBucket(weeklyByFamily, family, miss, hit, output, 1);
      }
    }

    if (!userPreview && obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
      userPreview = extractUserPreview(obj.content);
    } else if (!parentId && obj.type === 'SYSTEM_MESSAGE' && typeof obj.content === 'string') {
      const sub = extractSubagentInfo(obj.content);
      parentId = sub.parentId;
      taskPreview = sub.taskPreview;
    }
  }

  if (maxTsMs === 0) {
    try {
      maxTsMs = statSync(filePath).mtimeMs;
    } catch {
      maxTsMs = Date.now();
    }
  }

  return {
    conversationId,
    transcriptPath: filePath,
    latestTsMs: maxTsMs,
    fhLatestTsMs: fhMaxTsMs,
    wkLatestTsMs: wkMaxTsMs,
    allMiss, allHit, allOut, allSteps, allByFamily,
    fhMiss, fhHit, fhOut, fhSteps, fiveHourByFamily,
    wkMiss, wkHit, wkOut, wkSteps, weeklyByFamily,
    models,
    userPreview,
    parentId,
    taskPreview,
  };
}

export function calculateBucketCost(bucket, pricing) {
  return (
    pricing.miss * (bucket.miss / TOKENS_PER_MILLION) +
    pricing.hit * (bucket.hit / TOKENS_PER_MILLION) +
    pricing.output * (bucket.output / TOKENS_PER_MILLION)
  );
}

function compareModelFamilies(a, b) {
  const fa = typeof a === 'string' ? a : a.family;
  const fb = typeof b === 'string' ? b : b.family;
  if (fa === fb) return 0;
  if (fa === 'Neon') return -1;
  if (fb === 'Neon') return 1;
  if (fa === 'Hydrogen') return -1;
  if (fb === 'Hydrogen') return 1;
  return fa.localeCompare(fb);
}

export function summarizeByModel(byFamilyMap, userPrices, planTier, windowKind) {
  const rows = [];
  let totalUsage = 0;
  let totalMiss = 0;
  let totalHit = 0;
  let totalOut = 0;
  let totalSteps = 0;

  for (const bucket of byFamilyMap.values()) {
    const pricing = getEffectivePricing(bucket.family, userPrices, planTier, windowKind);
    const usage = calculateBucketCost(bucket, pricing);
    totalUsage += usage;
    totalMiss += bucket.miss;
    totalHit += bucket.hit;
    totalOut += bucket.output;
    totalSteps += bucket.steps;
    rows.push({
      family: bucket.family,
      miss: bucket.miss,
      hit: bucket.hit,
      output: bucket.output,
      steps: bucket.steps,
      pricing,
      usage,
    });
  }

  rows.sort(compareModelFamilies);
  return { rows, totalUsage, totalMiss, totalHit, totalOut, totalSteps };
}

export function scanUsage({
  rootDir = getDefaultAntigravityDir(),
  windowStartMs,
  windowEndMs,
  weeklyStartMs,
  weeklyEndMs,
  planTier = 'standard_pro',
  fiveHourPrices = {},
  weeklyPrices = {},
  allScopePricingKind = 'fiveHour',
} = {}) {
  const nowMs = Date.now();
  const resolvedTier = PLAN_TIERS[planTier] ? planTier : 'standard_pro';
  const fhEnd = Number.isFinite(windowEndMs) ? windowEndMs : nowMs;
  const fhStart = Number.isFinite(windowStartMs) ? windowStartMs : (fhEnd - FIVE_HOURS_MS);
  const wkEnd = Number.isFinite(weeklyEndMs) ? weeklyEndMs : nowMs;
  const wkStart = Number.isFinite(weeklyStartMs) ? weeklyStartMs : (wkEnd - SEVEN_DAYS_MS);

  const { brainDir, annotationsDir } = resolveBrainAndAnnotations(rootDir);
  if (!existsSync(brainDir)) {
    throw new Error(`找不到目录：${brainDir}`);
  }

  const annotationTitles = loadAnnotationTitles(annotationsDir);
  const files = findTranscriptFiles(brainDir);

  const rawList = [];
  const userPreviews = new Map();

  for (const filePath of files) {
    const parsed = parseTranscriptFile(
      brainDir,
      filePath,
      { startMs: fhStart, endMs: fhEnd },
      { startMs: wkStart, endMs: wkEnd }
    );
    rawList.push(parsed);
    if (parsed.userPreview) {
      userPreviews.set(parsed.conversationId, parsed.userPreview);
    }
  }

  const detectedSet = new Set(['Neon', 'Hydrogen']);
  const allModelTotals = new Map();
  const fhModelTotals = new Map();
  const wkModelTotals = new Map();
  const allSessions = [];
  const fiveHourSessions = [];
  const weeklySessions = [];

  const effectiveAllKind = allScopePricingKind === 'weekly' ? 'weekly' : 'fiveHour';
  const effectiveAllPrices = effectiveAllKind === 'weekly' ? weeklyPrices : fiveHourPrices;

  for (const raw of rawList) {
    const title = resolveTitle(raw.conversationId, annotationTitles, userPreviews, raw.parentId, raw.taskPreview);

    for (const m of raw.models) {
      detectedSet.add(classifyModelFamily(m));
    }
    for (const [fam, b] of raw.allByFamily) {
      detectedSet.add(fam);
      addTokenBucket(allModelTotals, fam, b.miss, b.hit, b.output, b.steps);
    }
    for (const [fam, b] of raw.fiveHourByFamily) {
      addTokenBucket(fhModelTotals, fam, b.miss, b.hit, b.output, b.steps);
    }
    for (const [fam, b] of raw.weeklyByFamily) {
      addTokenBucket(wkModelTotals, fam, b.miss, b.hit, b.output, b.steps);
    }

    const allModelSummary = summarizeByModel(raw.allByFamily, effectiveAllPrices, resolvedTier, effectiveAllKind);
    allSessions.push({
      conversationId: raw.conversationId,
      title,
      isSubagent: Boolean(raw.parentId),
      latestTsMs: raw.latestTsMs,
      miss: raw.allMiss,
      hit: raw.allHit,
      output: raw.allOut,
      steps: raw.allSteps,
      models: raw.models,
      families: [...raw.allByFamily.keys()].sort(compareModelFamilies),
      estimatedUsage: allModelSummary.totalUsage,
      byModel: allModelSummary.rows,
    });

    if (raw.fhSteps > 0) {
      const fhModelSummary = summarizeByModel(raw.fiveHourByFamily, fiveHourPrices, resolvedTier, 'fiveHour');
      fiveHourSessions.push({
        conversationId: raw.conversationId,
        title,
        isSubagent: Boolean(raw.parentId),
        latestTsMs: raw.fhLatestTsMs || raw.latestTsMs,
        miss: raw.fhMiss,
        hit: raw.fhHit,
        output: raw.fhOut,
        steps: raw.fhSteps,
        models: raw.models,
        families: [...raw.fiveHourByFamily.keys()].sort(compareModelFamilies),
        estimatedUsage: fhModelSummary.totalUsage,
        byModel: fhModelSummary.rows,
      });
    }

    if (raw.wkSteps > 0) {
      const wkModelSummary = summarizeByModel(raw.weeklyByFamily, weeklyPrices, resolvedTier, 'weekly');
      weeklySessions.push({
        conversationId: raw.conversationId,
        title,
        isSubagent: Boolean(raw.parentId),
        latestTsMs: raw.wkLatestTsMs || raw.latestTsMs,
        miss: raw.wkMiss,
        hit: raw.wkHit,
        output: raw.wkOut,
        steps: raw.wkSteps,
        models: raw.models,
        families: [...raw.weeklyByFamily.keys()].sort(compareModelFamilies),
        estimatedUsage: wkModelSummary.totalUsage,
        byModel: wkModelSummary.rows,
      });
    }
  }

  const sortNewestFirst = (a, b) => (b.latestTsMs - a.latestTsMs) || a.conversationId.localeCompare(b.conversationId);
  allSessions.sort(sortNewestFirst);
  fiveHourSessions.sort(sortNewestFirst);
  weeklySessions.sort(sortNewestFirst);

  const detectedFamilies = [...detectedSet].sort(compareModelFamilies);
  const effectiveFiveHourPrices = {};
  const effectiveWeeklyPrices = {};
  for (const fam of detectedFamilies) {
    effectiveFiveHourPrices[fam] = getEffectivePricing(fam, fiveHourPrices, resolvedTier, 'fiveHour');
    effectiveWeeklyPrices[fam] = getEffectivePricing(fam, weeklyPrices, resolvedTier, 'weekly');
  }

  const allTotals = summarizeByModel(allModelTotals, effectiveAllPrices, resolvedTier, effectiveAllKind);
  const fhTotals = summarizeByModel(fhModelTotals, fiveHourPrices, resolvedTier, 'fiveHour');
  const wkTotals = summarizeByModel(wkModelTotals, weeklyPrices, resolvedTier, 'weekly');

  return {
    scannedDir: brainDir,
    generatedAtMs: nowMs,
    planTier: resolvedTier,
    planTierLabel: PLAN_TIERS[resolvedTier].label,
    windowStartMs: fhStart,
    windowEndMs: fhEnd,
    weeklyStartMs: wkStart,
    weeklyEndMs: wkEnd,
    detectedFamilies,
    effectiveFiveHourPrices,
    effectiveWeeklyPrices,
    window: {
      sessionCount: fiveHourSessions.length,
      miss: fhTotals.totalMiss,
      hit: fhTotals.totalHit,
      output: fhTotals.totalOut,
      steps: fhTotals.totalSteps,
      estimatedUsage: fhTotals.totalUsage,
      byModel: fhTotals.rows,
      sessions: fiveHourSessions,
    },
    weekly: {
      sessionCount: weeklySessions.length,
      miss: wkTotals.totalMiss,
      hit: wkTotals.totalHit,
      output: wkTotals.totalOut,
      steps: wkTotals.totalSteps,
      estimatedUsage: wkTotals.totalUsage,
      byModel: wkTotals.rows,
      sessions: weeklySessions,
    },
    all: {
      pricingKind: effectiveAllKind,
      sessionCount: allSessions.length,
      miss: allTotals.totalMiss,
      hit: allTotals.totalHit,
      output: allTotals.totalOut,
      steps: allTotals.totalSteps,
      estimatedUsage: allTotals.totalUsage,
      byModel: allTotals.rows,
      sessions: allSessions,
    },
  };
}

function resolveTitle(conversationId, annotationTitles, userPreviews, parentId, taskPreview) {
  if (annotationTitles.has(conversationId)) return annotationTitles.get(conversationId);
  if (userPreviews.has(conversationId)) return userPreviews.get(conversationId);
  if (parentId) {
    const parentLabel = annotationTitles.get(parentId) || userPreviews.get(parentId) || parentId.slice(0, 8);
    return taskPreview ? `[子会话] ${parentLabel} - ${taskPreview}` : `[子会话] ${parentLabel}`;
  }
  return conversationId;
}

export function formatLocalTime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function escapeCsvField(val) {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function sanitizeExcelText(text) {
  if (!text) return '';
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

export function buildCsvContent(scanResult, { scope = 'all', includeTitle = false, actualUsage = null } = {}) {
  const bucket = scope === 'window'
    ? scanResult.window
    : scope === 'weekly'
      ? scanResult.weekly
      : scanResult.all;

  const scopeLabel = scope === 'window'
    ? '当前5小时窗口'
    : scope === 'weekly'
      ? '当前周额度窗口'
      : '全量历史会话';

  const pricingKindLabel = (scope === 'weekly' || (scope === 'all' && scanResult.all?.pricingKind === 'weekly'))
    ? '周额度单价'
    : '5小时额度单价';

  const rows = [];
  const pushRow = (...fields) => rows.push(fields.map(escapeCsvField).join(','));

  pushRow('项目', '数值');
  pushRow('统计时间', formatLocalTime(scanResult.generatedAtMs));
  pushRow('套餐类型', scanResult.planTierLabel || '正价 Pro');
  pushRow('计价体系', pricingKindLabel);
  pushRow('统计范围', scopeLabel);
  if (scope === 'window') {
    pushRow('窗口范围', `${formatLocalTime(scanResult.windowStartMs)} ~ ${formatLocalTime(scanResult.windowEndMs)}`);
  } else if (scope === 'weekly') {
    pushRow('窗口范围', `${formatLocalTime(scanResult.weeklyStartMs)} ~ ${formatLocalTime(scanResult.weeklyEndMs)}`);
  }
  pushRow('扫描目录', scanResult.scannedDir);
  pushRow('计算公式', '按模型累加: 单价_未命中*(缓存未命中token数/1000000)+单价_命中*(缓存命中token数/1000000)+单价_输出*(输出token数/1000000)');

  for (const m of bucket.byModel) {
    const p = m.pricing;
    pushRow(
      `模型[${m.family}]代入计算`,
      `${p.miss}*(${m.miss}/1000000)+${p.hit}*(${m.hit}/1000000)+${p.output}*(${m.output}/1000000)=${m.usage.toFixed(6)}`
    );
  }

  pushRow(scope === 'weekly' ? '推断周额度用量' : '推断5小时额度用量', bucket.estimatedUsage.toFixed(6));
  if (actualUsage !== null && Number.isFinite(Number(actualUsage))) {
    const actual = Number(actualUsage);
    pushRow('填写实际用量', actual.toFixed(6));
    pushRow('估算与实际差值(估算-实际)', (bucket.estimatedUsage - actual).toFixed(6));
  }
  pushRow('缓存未命中Token总数', String(bucket.miss));
  pushRow('缓存命中Token总数', String(bucket.hit));
  pushRow('输出Token总数', String(bucket.output));
  pushRow('会话总数', String(bucket.sessionCount));
  rows.push('');

  if (includeTitle) {
    pushRow('会话ID', '对话名称', '最新时间', '缓存未命中Token数', '缓存命中Token数', '输出Token数', '推断用量', '模型');
  } else {
    pushRow('会话ID', '最新时间', '缓存未命中Token数', '缓存命中Token数', '输出Token数', '推断用量', '模型');
  }

  for (const s of bucket.sessions) {
    const modelList = s.models.length > 0 ? s.models.join(', ') : '-';
    const timeStr = formatLocalTime(s.latestTsMs);
    if (includeTitle) {
      pushRow(
        s.conversationId,
        sanitizeExcelText(s.title),
        timeStr,
        String(s.miss),
        String(s.hit),
        String(s.output),
        s.estimatedUsage.toFixed(6),
        modelList
      );
    } else {
      pushRow(
        s.conversationId,
        timeStr,
        String(s.miss),
        String(s.hit),
        String(s.output),
        s.estimatedUsage.toFixed(6),
        modelList
      );
    }
  }

  return rows.join('\r\n') + '\r\n';
}

export function loadPluginSettings(settingsPath) {
  try {
    if (!existsSync(settingsPath)) return {};
    return JSON.parse(readFileSync(settingsPath, 'utf8')) || {};
  } catch {
    return {};
  }
}

export function savePluginSettings(settingsPath, settings) {
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
}

function toModelTokenMap(byModelRows) {
  const map = {};
  for (const r of byModelRows || []) {
    map[r.family] = {
      miss: r.miss,
      hit: r.hit,
      output: r.output,
      steps: r.steps,
    };
  }
  return map;
}

function toNullableNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function createQuotaRecord({
  id,
  rootDir = getDefaultAntigravityDir(),
  planTier = 'standard_pro',
  fiveHourResetMs,
  fiveHourRemaining,
  weeklyResetMs,
  weeklyRemaining,
  note = '',
  recordedAtMs = Date.now(),
} = {}) {
  const fhResetMs = Number.isFinite(fiveHourResetMs) ? fiveHourResetMs : recordedAtMs;
  const fhStart = fhResetMs - FIVE_HOURS_MS;
  const fhEnd = Math.min(fhResetMs, recordedAtMs);
  const wkResetMs = Number.isFinite(weeklyResetMs) ? weeklyResetMs : recordedAtMs;
  const wkStart = wkResetMs - SEVEN_DAYS_MS;
  const wkEnd = Math.min(wkResetMs, recordedAtMs);

  const scan = scanUsage({
    rootDir,
    windowStartMs: fhStart,
    windowEndMs: fhEnd,
    weeklyStartMs: wkStart,
    weeklyEndMs: wkEnd,
    planTier,
  });

  const fhRem = toNullableNumber(fiveHourRemaining);
  const wkRem = toNullableNumber(weeklyRemaining);

  return {
    id: id || `${recordedAtMs}_${Math.random().toString(36).slice(2, 8)}`,
    recordedAtMs,
    recordedAtLocal: formatLocalTime(recordedAtMs),
    planTier: scan.planTier,
    planTierLabel: scan.planTierLabel,
    note: typeof note === 'string' ? note.trim() : '',
    fiveHour: {
      resetAtMs: fhResetMs,
      resetAtLocal: formatLocalTime(fhResetMs),
      windowStartLocal: formatLocalTime(fhStart),
      windowEndLocal: formatLocalTime(fhEnd),
      remainingQuota: fhRem,
      assumedUsedFrom100: fhRem !== null && fhRem <= 100 ? Number((100 - fhRem).toFixed(6)) : null,
      sessionCount: scan.window.sessionCount,
      totalTokens: {
        miss: scan.window.miss,
        hit: scan.window.hit,
        output: scan.window.output,
        steps: scan.window.steps,
      },
      byModel: toModelTokenMap(scan.window.byModel),
    },
    weekly: {
      resetAtMs: wkResetMs,
      resetAtLocal: formatLocalTime(wkResetMs),
      windowStartLocal: formatLocalTime(wkStart),
      windowEndLocal: formatLocalTime(wkEnd),
      remainingQuota: wkRem,
      assumedUsedFrom100: wkRem !== null && wkRem <= 100 ? Number((100 - wkRem).toFixed(6)) : null,
      sessionCount: scan.weekly.sessionCount,
      totalTokens: {
        miss: scan.weekly.miss,
        hit: scan.weekly.hit,
        output: scan.weekly.output,
        steps: scan.weekly.steps,
      },
      byModel: toModelTokenMap(scan.weekly.byModel),
    },
  };
}

export function loadQuotaRecords(recordsPath) {
  try {
    if (!existsSync(recordsPath)) return [];
    const data = JSON.parse(readFileSync(recordsPath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function saveQuotaRecords(recordsPath, records) {
  mkdirSync(dirname(recordsPath), { recursive: true });
  writeFileSync(recordsPath, JSON.stringify(records, null, 2), 'utf8');
}

export function buildCalibrationJson(records, pluginVersion = '1.2.0') {
  return JSON.stringify(
    {
      schemaVersion: 1,
      pluginVersion,
      exportedAtLocal: formatLocalTime(Date.now()),
      privacyNotice: '不包含任何对话名称、会话ID、本地路径或聊天内容，仅包含重置时间、剩余额度与分模型聚合Token数。',
      recordCount: records.length,
      records,
    },
    null,
    2
  );
}

export function buildCalibrationCsv(records) {
  const familySet = new Set();
  for (const rec of records) {
    for (const f of Object.keys(rec.fiveHour?.byModel || {})) familySet.add(f);
    for (const f of Object.keys(rec.weekly?.byModel || {})) familySet.add(f);
  }
  const families = [...familySet].sort(compareModelFamilies);

  const headers = [
    '记录时间',
    '套餐类型',
    '备注',
    '5小时重置时间',
    '5小时剩余额度',
    '5小时参考已用(100-剩余)',
    '5小时总未命中Token',
    '5小时总命中Token',
    '5小时总输出Token',
    '周重置时间',
    '周剩余额度',
    '周参考已用(100-剩余)',
    '周总未命中Token',
    '周总命中Token',
    '周总输出Token',
  ];

  for (const f of families) {
    headers.push(`5h_${f}_未命中`, `5h_${f}_命中`, `5h_${f}_输出`);
  }
  for (const f of families) {
    headers.push(`周_${f}_未命中`, `周_${f}_命中`, `周_${f}_输出`);
  }

  const lines = [headers.map(escapeCsvField).join(',')];

  for (const rec of records) {
    const fh = rec.fiveHour || {};
    const wk = rec.weekly || {};
    const fhTot = fh.totalTokens || {};
    const wkTot = wk.totalTokens || {};

    const row = [
      rec.recordedAtLocal || '',
      rec.planTierLabel || rec.planTier || '',
      sanitizeExcelText(rec.note || ''),
      fh.resetAtLocal || '',
      fh.remainingQuota ?? '',
      fh.assumedUsedFrom100 ?? '',
      fhTot.miss ?? 0,
      fhTot.hit ?? 0,
      fhTot.output ?? 0,
      wk.resetAtLocal || '',
      wk.remainingQuota ?? '',
      wk.assumedUsedFrom100 ?? '',
      wkTot.miss ?? 0,
      wkTot.hit ?? 0,
      wkTot.output ?? 0,
    ];

    for (const f of families) {
      const m = fh.byModel?.[f];
      row.push(m?.miss ?? 0, m?.hit ?? 0, m?.output ?? 0);
    }
    for (const f of families) {
      const m = wk.byModel?.[f];
      row.push(m?.miss ?? 0, m?.hit ?? 0, m?.output ?? 0);
    }

    lines.push(row.map(escapeCsvField).join(','));
  }

  return lines.join('\r\n') + '\r\n';
}
