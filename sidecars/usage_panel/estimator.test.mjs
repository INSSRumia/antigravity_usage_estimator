import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildCsvContent,
  classifyModelFamily,
  FIVE_HOURS_MS,
  scanUsage,
} from './estimator.mjs';

test('classifyModelFamily maps Neon, Hydrogen, Carbon, Flash properly', () => {
  assert.equal(classifyModelFamily('gemini-4-neon-high'), 'Neon');
  assert.equal(classifyModelFamily('gemini-4-neon-medium'), 'Neon');
  assert.equal(classifyModelFamily('gemini-4-hydrogen-tiered-high'), 'Hydrogen');
  assert.equal(classifyModelFamily('gemini-4-carbon-low'), 'Carbon');
  assert.equal(classifyModelFamily('gemini-3.8-flash-medium'), 'Flash');
  assert.equal(classifyModelFamily(''), '未知模型');
});

test('scanUsage separates 5-hour window vs all history, inherits CHECKPOINT model, and applies per-model prices', () => {
  const root = join(tmpdir(), `agy_plugin_test_${Date.now()}`);
  try {
    const convA = '11111111-1111-1111-1111-111111111111';
    const convB = '22222222-2222-2222-2222-222222222222';
    mkdirSync(join(root, 'brain', convA, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(root, 'brain', convB, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(join(root, 'annotations'), { recursive: true });

    writeFileSync(join(root, 'annotations', `${convA}.pbtxt`), 'title:"Window Neon Chat"', 'utf8');
    writeFileSync(join(root, 'annotations', `${convB}.pbtxt`), 'title:"Old Hydrogen Chat"', 'utf8');

    const nowMs = Date.parse('2026-12-05T10:00:00Z');
    const inWin1 = '2026-12-05T08:00:00Z';
    const inWin2 = '2026-12-05T09:00:00Z';
    const outWin = '2026-12-04T08:00:00Z';

    // convA: 1 old Neon step + 1 in-window Neon step + 1 in-window CHECKPOINT (no model field -> inherits Neon)
    writeFileSync(
      join(root, 'brain', convA, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: outWin, model: 'gemini-4-neon-high', input_tokens: 100_000, cache_read_tokens: 0, output_tokens: 0 }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: inWin1, model: 'gemini-4-neon-high', input_tokens: 500_000, cache_read_tokens: 5_000_000, output_tokens: 250_000 }),
        JSON.stringify({ type: 'CHECKPOINT', created_at: inWin2, input_tokens: 500_000, cache_read_tokens: 5_000_000, output_tokens: 250_000 }),
      ].join('\n'),
      'utf8'
    );

    // convB: Hydrogen inside window
    writeFileSync(
      join(root, 'brain', convB, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: inWin1, model: 'gemini-4-hydrogen-high', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 1_000_000 }),
      ].join('\n'),
      'utf8'
    );

    // 默认仅 Neon 有价格 (20 / 0.2 / 20)，Hydrogen 默认为 0
    const resDefault = scanUsage({
      rootDir: root,
      windowStartMs: nowMs - FIVE_HOURS_MS,
      windowEndMs: nowMs,
    });

    assert.equal(resDefault.all.sessionCount, 2);
    assert.equal(resDefault.window.sessionCount, 2);
    // Window Neon: miss=1M (20) + hit=10M (2) + out=0.5M (10) = 32
    assert.ok(Math.abs(resDefault.window.estimatedUsage - 32) < 1e-9);
    // All Neon: +0.1M miss (+2) = 34
    assert.ok(Math.abs(resDefault.all.estimatedUsage - 34) < 1e-9);

    // 配置 Hydrogen 单价后重新计算
    const resCustom = scanUsage({
      rootDir: root,
      windowStartMs: nowMs - FIVE_HOURS_MS,
      windowEndMs: nowMs,
      modelPrices: { Hydrogen: { miss: 5, hit: 0.1, output: 10 } },
    });
    // Window: Neon 32 + Hydrogen (5*1 + 10*1 = 15) = 47
    assert.ok(Math.abs(resCustom.window.estimatedUsage - 47) < 1e-9);

    // CSV 默认不携带对话名称
    const csvPrivate = buildCsvContent(resCustom, { scope: 'window', includeTitle: false, actualUsage: 45 });
    assert.doesNotMatch(csvPrivate, /对话名称/);
    assert.doesNotMatch(csvPrivate, /Window Neon Chat/);
    assert.match(csvPrivate, /推断5小时额度用量,47\.000000/);
    assert.match(csvPrivate, /填写实际用量,45\.000000/);

    const csvPublic = buildCsvContent(resCustom, { scope: 'all', includeTitle: true });
    assert.match(csvPublic, /对话名称/);
    assert.match(csvPublic, /Window Neon Chat/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
