import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const TOKENS_PER_MILLION = 1_000_000;
export const NEON_DEFAULT_PRICING = Object.freeze({ miss: 20, hit: 0.2, output: 20 });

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

export function getEffectivePricing(family, userModelPrices = {}) {
  const custom = userModelPrices?.[family];
  if (custom && typeof custom === 'object') {
    const miss = toNonNegNumber(custom.miss);
    const hit = toNonNegNumber(custom.hit);
    const output = toNonNegNumber(custom.output);
    if (miss !== null && hit !== null && output !== null) {
      return { miss, hit, output, configured: true };
    }
  }
  if (family === 'Neon') {
    return { ...NEON_DEFAULT_PRICING, configured: true };
  }
  return { miss: 0, hit: 0, output: 0, configured: false };
}

function toNonNegNumber(val) {
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : null;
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

function parseTranscriptFile(brainDir, filePath, windowStartMs, windowEndMs) {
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
  const windowByFamily = new Map();
  const models = [];
  const modelSet = new Set();

  let allMiss = 0, allHit = 0, allOut = 0, allSteps = 0;
  let winMiss = 0, winHit = 0, winOut = 0, winSteps = 0;
  let maxTsMs = 0;
  let winMaxTsMs = 0;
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

    if (Number.isFinite(tsMs) && tsMs >= windowStartMs && tsMs <= windowEndMs) {
      winSteps++;
      if (tsMs > winMaxTsMs) winMaxTsMs = tsMs;
      if (miss > 0 || hit > 0 || output > 0) {
        winMiss += miss;
        winHit += hit;
        winOut += output;
        addTokenBucket(windowByFamily, family, miss, hit, output, 1);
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
    winLatestTsMs: winMaxTsMs,
    allMiss, allHit, allOut, allSteps,
    allByFamily,
    winMiss, winHit, winOut, winSteps,
    windowByFamily,
    models,
    userPreview,
    parentId,
    taskPreview,
  };
}

function toPositiveInt(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

export function calculateBucketCost(bucket, pricing) {
  return (
    pricing.miss * (bucket.miss / TOKENS_PER_MILLION) +
    pricing.hit * (bucket.hit / TOKENS_PER_MILLION) +
    pricing.output * (bucket.output / TOKENS_PER_MILLION)
  );
}

export function summarizeByModel(byFamilyMap, modelPrices) {
  const rows = [];
  let totalUsage = 0;
  let totalMiss = 0;
  let totalHit = 0;
  let totalOut = 0;
  let totalSteps = 0;

  for (const bucket of byFamilyMap.values()) {
    const pricing = getEffectivePricing(bucket.family, modelPrices);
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

function compareModelFamilies(a, b) {
  const fa = typeof a === 'string' ? a : a.family;
  const fb = typeof b === 'string' ? b : b.family;
  if (fa === fb) return 0;
  if (fa === 'Neon') return -1;
  if (fb === 'Neon') return 1;
  return fa.localeCompare(fb);
}

export function scanUsage({
  rootDir = getDefaultAntigravityDir(),
  windowStartMs,
  windowEndMs,
  modelPrices = {},
} = {}) {
  const nowMs = Date.now();
  const effectiveEnd = Number.isFinite(windowEndMs) ? windowEndMs : nowMs;
  const effectiveStart = Number.isFinite(windowStartMs) ? windowStartMs : (effectiveEnd - FIVE_HOURS_MS);

  const { brainDir, annotationsDir } = resolveBrainAndAnnotations(rootDir);
  if (!existsSync(brainDir)) {
    throw new Error(`找不到目录：${brainDir}`);
  }

  const annotationTitles = loadAnnotationTitles(annotationsDir);
  const files = findTranscriptFiles(brainDir);

  const rawList = [];
  const userPreviews = new Map();

  for (const filePath of files) {
    const parsed = parseTranscriptFile(brainDir, filePath, effectiveStart, effectiveEnd);
    rawList.push(parsed);
    if (parsed.userPreview) {
      userPreviews.set(parsed.conversationId, parsed.userPreview);
    }
  }

  const detectedSet = new Set(['Neon']);
  const allModelTotals = new Map();
  const windowModelTotals = new Map();
  const allSessions = [];
  const windowSessions = [];

  for (const raw of rawList) {
    const title = resolveTitle(raw.conversationId, annotationTitles, userPreviews, raw.parentId, raw.taskPreview);

    for (const m of raw.models) {
      detectedSet.add(classifyModelFamily(m));
    }
    for (const [fam, b] of raw.allByFamily) {
      detectedSet.add(fam);
      addTokenBucket(allModelTotals, fam, b.miss, b.hit, b.output, b.steps);
    }
    for (const [fam, b] of raw.windowByFamily) {
      addTokenBucket(windowModelTotals, fam, b.miss, b.hit, b.output, b.steps);
    }

    const allModelSummary = summarizeByModel(raw.allByFamily, modelPrices);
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

    if (raw.winSteps > 0) {
      const winModelSummary = summarizeByModel(raw.windowByFamily, modelPrices);
      windowSessions.push({
        conversationId: raw.conversationId,
        title,
        isSubagent: Boolean(raw.parentId),
        latestTsMs: raw.winLatestTsMs || raw.latestTsMs,
        miss: raw.winMiss,
        hit: raw.winHit,
        output: raw.winOut,
        steps: raw.winSteps,
        models: raw.models,
        families: [...raw.windowByFamily.keys()].sort(compareModelFamilies),
        estimatedUsage: winModelSummary.totalUsage,
        byModel: winModelSummary.rows,
      });
    }
  }

  allSessions.sort((a, b) => (b.latestTsMs - a.latestTsMs) || a.conversationId.localeCompare(b.conversationId));
  windowSessions.sort((a, b) => (b.latestTsMs - a.latestTsMs) || a.conversationId.localeCompare(b.conversationId));

  const detectedFamilies = [...detectedSet].sort(compareModelFamilies);
  const effectiveModelPrices = {};
  for (const fam of detectedFamilies) {
    effectiveModelPrices[fam] = getEffectivePricing(fam, modelPrices);
  }

  const allTotals = summarizeByModel(allModelTotals, modelPrices);
  const windowTotals = summarizeByModel(windowModelTotals, modelPrices);

  return {
    scannedDir: brainDir,
    generatedAtMs: nowMs,
    windowStartMs: effectiveStart,
    windowEndMs: effectiveEnd,
    detectedFamilies,
    effectiveModelPrices,
    window: {
      sessionCount: windowSessions.length,
      miss: windowTotals.totalMiss,
      hit: windowTotals.totalHit,
      output: windowTotals.totalOut,
      steps: windowTotals.totalSteps,
      estimatedUsage: windowTotals.totalUsage,
      byModel: windowTotals.rows,
      sessions: windowSessions,
    },
    all: {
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
  const bucket = scope === 'window' ? scanResult.window : scanResult.all;
  const rows = [];
  const pushRow = (...fields) => rows.push(fields.map(escapeCsvField).join(','));

  pushRow('项目', '数值');
  pushRow('统计时间', formatLocalTime(scanResult.generatedAtMs));
  pushRow('统计范围', scope === 'window' ? '当前5小时窗口' : '全量历史会话');
  if (scope === 'window') {
    pushRow('窗口范围', `${formatLocalTime(scanResult.windowStartMs)} ~ ${formatLocalTime(scanResult.windowEndMs)}`);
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

  pushRow('推断5小时额度用量', bucket.estimatedUsage.toFixed(6));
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
