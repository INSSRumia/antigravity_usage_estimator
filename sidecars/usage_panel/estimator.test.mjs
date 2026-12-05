import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildCalibrationCsv,
  buildCalibrationJson,
  buildCsvContent,
  classifyModelFamily,
  createQuotaRecord,
  FIVE_HOURS_MS,
  getEffectivePricing,
  scanUsage,
  SEVEN_DAYS_MS,
} from './estimator.mjs';

test('classifyModelFamily maps Neon, Hydrogen, Carbon, Flash properly', () => {
  assert.equal(classifyModelFamily('gemini-4-neon-high'), 'Neon');
  assert.equal(classifyModelFamily('gemini-4-neon-medium'), 'Neon');
  assert.equal(classifyModelFamily('gemini-4-hydrogen-tiered-high'), 'Hydrogen');
  assert.equal(classifyModelFamily('gemini-4-carbon-low'), 'Carbon');
  assert.equal(classifyModelFamily('gemini-3.8-flash-medium'), 'Flash');
  assert.equal(classifyModelFamily(''), '未知模型');
});

test('Pro tier defaults match standard_pro and 2x budget_pro rules', () => {
  const stdNeon = getEffectivePricing('Neon', {}, 'standard_pro', 'fiveHour');
  const stdHyd = getEffectivePricing('Hydrogen', {}, 'standard_pro', 'fiveHour');
  assert.deepEqual(stdNeon, { miss: 20, hit: 0.2, output: 20, configured: true });
  assert.deepEqual(stdHyd, { miss: 10, hit: 0.1, output: 10, configured: true });

  const budNeon = getEffectivePricing('Neon', {}, 'budget_pro', 'fiveHour');
  const budHyd = getEffectivePricing('Hydrogen', {}, 'budget_pro', 'fiveHour');
  assert.deepEqual(budNeon, { miss: 40, hit: 0.4, output: 40, configured: true });
  assert.deepEqual(budHyd, { miss: 20, hit: 0.2, output: 20, configured: true });

  const stdWeeklyHyd = getEffectivePricing('Hydrogen', {}, 'standard_pro', 'weekly');
  assert.deepEqual(stdWeeklyHyd, { miss: 0, hit: 0, output: 0, configured: false });
});

test('scanUsage separates 5-hour, weekly, and all-history windows with tier and weekly prices', () => {
  const root = join(tmpdir(), `agy_plugin_test_${Date.now()}`);
  try {
    const convA = '11111111-1111-1111-1111-111111111111';
    const convB = '22222222-2222-2222-2222-222222222222';
    mkdirSync(join(root, 'brain', convA, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(root, 'brain', convB, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(root, 'annotations'), { recursive: true });

    writeFileSync(join(root, 'annotations', `${convA}.pbtxt`), 'title:"Window Neon Chat"', 'utf8');
    writeFileSync(join(root, 'annotations', `${convB}.pbtxt`), 'title:"Weekly Hydrogen Chat"', 'utf8');

    const nowMs = Date.parse('2026-12-05T10:00:00Z');
    const in5h1 = '2026-12-05T08:00:00Z';
    const in5h2 = '2026-12-05T09:00:00Z';
    const inWeekOnly = '2026-12-02T10:00:00Z'; // 3 days ago: inside 7d, outside 5h
    const olderThanWeek = '2026-11-20T10:00:00Z'; // 15 days ago: outside both windows

    // convA: 1 step outside 7d + 1 Neon step in 5h + 1 CHECKPOINT in 5h (inherits Neon)
    writeFileSync(
      join(root, 'brain', convA, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: olderThanWeek, model: 'gemini-4-neon-high', input_tokens: 100_000, cache_read_tokens: 0, output_tokens: 0 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: in5h1, model: 'gemini-4-neon-high', input_tokens: 500_000, cache_read_tokens: 5_000_000, output_tokens: 250_000 }),
        JSON.stringify({ type: 'CHECKPOINT', created_at: in5h2, input_tokens: 500_000, cache_read_tokens: 5_000_000, output_tokens: 250_000 }),
      ].join('\n'),
      'utf8'
    );

    // convB: 1 Hydrogen step in 5h + 1 Hydrogen step 3 days ago (weekly only)
    writeFileSync(
      join(root, 'brain', convB, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: inWeekOnly, model: 'gemini-4-hydrogen-high', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 0 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: in5h1, model: 'gemini-4-hydrogen-high', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 1_000_000 }),
      ].join('\n'),
      'utf8'
    );

    // 正价 Pro：5小时 Neon=32, Hydrogen=(10*1+10*1)=20 -> 总计 52
    const resStd = scanUsage({
      rootDir: root,
      windowStartMs: nowMs - FIVE_HOURS_MS,
      windowEndMs: nowMs,
      weeklyStartMs: nowMs - SEVEN_DAYS_MS,
      weeklyEndMs: nowMs,
      planTier: 'standard_pro',
      weeklyPrices: {
        Neon: { miss: 2, hit: 0.02, output: 2, configured: true },
        Hydrogen: { miss: 1, hit: 0.01, output: 1, configured: true },
      },
    });

    assert.ok(Math.abs(resStd.window.estimatedUsage - 52) < 1e-9);
    // Weekly: Neon(1M,10M,0.5M)=2+0.2+1=3.2; Hydrogen(2M,0,1M)=2+1=3 -> 6.2
    assert.ok(Math.abs(resStd.weekly.estimatedUsage - 6.2) < 1e-9);
    // All (with default fiveHour pricing): 52 + older Neon 2 + weekOnly Hydrogen 10 = 64
    assert.ok(Math.abs(resStd.all.estimatedUsage - 64) < 1e-9);

    // 低价 Pro：5小时单价是正价两倍 -> 52 * 2 = 104
    const resBudget = scanUsage({
      rootDir: root,
      windowStartMs: nowMs - FIVE_HOURS_MS,
      windowEndMs: nowMs,
      weeklyStartMs: nowMs - SEVEN_DAYS_MS,
      weeklyEndMs: nowMs,
      planTier: 'budget_pro',
    });
    assert.ok(Math.abs(resBudget.window.estimatedUsage - 104) < 1e-9);
    assert.equal(resBudget.weekly.estimatedUsage, 0);

    // CSV 周额度导出验证（默认不携带对话名称）
    const csvWeekly = buildCsvContent(resStd, { scope: 'weekly', includeTitle: false, actualUsage: 6.0 });
    assert.doesNotMatch(csvWeekly, /对话名称/);
    assert.doesNotMatch(csvWeekly, /Weekly Hydrogen Chat/);
    assert.match(csvWeekly, /推断周额度用量,6\.200000/);
    assert.match(csvWeekly, /填写实际用量,6\.000000/);
    assert.match(csvWeekly, /套餐类型,正价 Pro/);

    // 额度记录快照与反推导出验证（绝不包含对话名称/ID，且窗口截止到 recordedAtMs）
    const snapshotAtMs = Date.parse('2026-12-05T08:30:00Z');
    const record = createQuotaRecord({
      rootDir: root,
      planTier: 'budget_pro',
      fiveHourResetMs: nowMs,
      fiveHourRemaining: 72.5,
      weeklyResetMs: nowMs,
      weeklyRemaining: 88,
      note: 'Carbon + Hydrogen test',
      recordedAtMs: snapshotAtMs,
    });
    assert.equal(record.fiveHour.remainingQuota, 72.5);
    assert.equal(record.fiveHour.assumedUsedFrom100, 27.5);
    assert.equal(record.weekly.remainingQuota, 88);
    // 09:00 的 CHECKPOINT 晚于记录时间 08:30，不应计入该条快照
    assert.equal(record.fiveHour.byModel.Neon.miss, 500_000);
    assert.equal(record.weekly.byModel.Hydrogen.miss, 2_000_000);

    const calJson = buildCalibrationJson([record], '1.2.0');
    assert.doesNotMatch(calJson, /Window Neon Chat/);
    assert.doesNotMatch(calJson, /Weekly Hydrogen Chat/);
    assert.doesNotMatch(calJson, /11111111-1111-1111-1111-111111111111/);
    assert.match(calJson, /"remainingQuota": 72\.5/);

    const calCsv = buildCalibrationCsv([record]);
    assert.doesNotMatch(calCsv, /Window Neon Chat/);
    assert.match(calCsv, /5h_Neon_未命中/);
    assert.match(calCsv, /周_Hydrogen_未命中/);
    assert.match(calCsv, /低价 Pro/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
