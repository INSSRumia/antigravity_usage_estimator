const TABS = ['window', 'weekly', 'records', 'export', 'pricing'];

const state = {
  payload: null,
  activeTab: 'window',
  draftFiveHour: {},
  draftWeekly: {},
};

const $ = (id) => document.getElementById(id);

function fmtInt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtNum(n, digits = 4) {
  return Number(n || 0).toFixed(digits);
}

function fmtTime(ms) {
  const d = new Date(ms);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function toLocalDateTimeInput(ms) {
  const d = new Date(ms);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function setStatus(text, isError = false) {
  const el = $('status-line');
  el.textContent = text;
  el.style.color = isError ? 'var(--ui-danger)' : 'var(--ui-fg-muted)';
}

function syncColorSchemeFromHost() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim()
    || getComputedStyle(document.body).backgroundColor;
  const rgbMatch = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(bg);
  let isDark = false;
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    isDark = (0.299 * r + 0.587 * g + 0.114 * b) < 128;
  } else if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(bg)) {
    const hex = bg.slice(1);
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
    const r = Number.parseInt(full.slice(0, 2), 16);
    const g = Number.parseInt(full.slice(2, 4), 16);
    const b = Number.parseInt(full.slice(4, 6), 16);
    isDark = (0.299 * r + 0.587 * g + 0.114 * b) < 128;
  }
  const mode = isDark ? 'dark' : 'light';
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

window.addEventListener('message', (event) => {
  if (event.data?.type === 'theme-change') {
    queueMicrotask(syncColorSchemeFromHost);
  }
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiFetch(path, options = {}) {
  const fetcher = window.sidecar?.fetch ? window.sidecar.fetch : fetch;
  const res = await fetcher(path, options);
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function switchTab(tabName) {
  state.activeTab = tabName;
  for (const name of TABS) {
    const active = name === tabName;
    $(`tabbtn-${name}`).classList.toggle('active', active);
    $(`tabbtn-${name}`).setAttribute('aria-selected', String(active));
    $(`tab-${name}`).classList.toggle('active', active);
  }
}

function renderModelRows(tbody, rows) {
  tbody.innerHTML = '';
  if (!rows || rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--ui-fg-muted)">当前范围无用量记录</td></tr>';
    return;
  }
  for (const r of rows) {
    const tr = document.createElement('tr');
    const p = r.pricing;
    const badge = p.configured
      ? `<span class="badge badge-ok">${p.miss}/${p.hit}/${p.output}</span>`
      : `<span class="badge badge-warn">未定价(0)</span>`;
    tr.innerHTML = `
      <td><strong>${escapeHtml(r.family)}</strong></td>
      <td class="num">${fmtInt(r.miss)}</td>
      <td class="num">${fmtInt(r.hit)}</td>
      <td class="num">${fmtInt(r.output)}</td>
      <td class="num">${badge}</td>
      <td class="num"><strong>${fmtNum(r.usage)}</strong></td>
    `;
    tbody.appendChild(tr);
  }
}

function renderSessionRows(tbody, sessions) {
  tbody.innerHTML = '';
  if (!sessions || sessions.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--ui-fg-muted)">当前范围暂无会话</td></tr>';
    return;
  }
  for (const s of sessions) {
    const tr = document.createElement('tr');
    const models = s.families && s.families.length > 0 ? s.families.join(', ') : '-';
    tr.innerHTML = `
      <td style="white-space:nowrap">${escapeHtml(fmtTime(s.latestTsMs))}</td>
      <td class="session-cell">
        <div class="session-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div>
        <div class="session-id">${escapeHtml(s.conversationId)}</div>
      </td>
      <td class="num">${fmtInt(s.miss)}</td>
      <td class="num">${fmtInt(s.hit)}</td>
      <td class="num">${fmtInt(s.output)}</td>
      <td class="num"><strong>${fmtNum(s.estimatedUsage)}</strong></td>
      <td>${escapeHtml(models)}</td>
    `;
    tbody.appendChild(tr);
  }
}

function renderEditablePriceTable(tbody, detectedFamilies, pricesMap, draftTarget, planTier, windowKind) {
  tbody.innerHTML = '';
  for (const fam of detectedFamilies) {
    const p = pricesMap[fam] || { miss: 0, hit: 0, output: 0, configured: false };
    draftTarget[fam] = {
      miss: p.miss,
      hit: p.hit,
      output: p.output,
      configured: Boolean(p.configured),
    };

    const isPreset = windowKind === 'fiveHour' && (fam === 'Neon' || fam === 'Hydrogen');
    const statusHtml = isPreset
      ? `<span class="badge badge-ok">${planTier === 'budget_pro' ? '低价Pro预设' : '正价Pro预设'}</span>`
      : p.configured
        ? '<span class="badge badge-ok">已配置</span>'
        : '<span class="badge badge-warn">未定价(0)</span>';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(fam)}</strong></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-kind="${windowKind}" data-fam="${escapeHtml(fam)}" data-field="miss" value="${p.miss}"></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-kind="${windowKind}" data-fam="${escapeHtml(fam)}" data-field="hit" value="${p.hit}"></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-kind="${windowKind}" data-fam="${escapeHtml(fam)}" data-field="output" value="${p.output}"></td>
      <td>${statusHtml}</td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll('input[data-fam]').forEach((input) => {
    input.addEventListener('input', () => {
      const fam = input.dataset.fam;
      const field = input.dataset.field;
      const val = Number(input.value);
      if (!draftTarget[fam]) draftTarget[fam] = { miss: 0, hit: 0, output: 0, configured: true };
      draftTarget[fam][field] = Number.isFinite(val) && val >= 0 ? val : 0;
      draftTarget[fam].configured = true;
    });
  });
}

function updateComparisonBlock(estValue, inputEl, actualEl, diffEl, ratioEl) {
  const raw = inputEl.value.trim();
  const actual = raw !== '' ? Number(raw) : NaN;
  if (Number.isFinite(actual) && actual >= 0) {
    actualEl.textContent = fmtNum(actual);
    const diff = estValue - actual;
    diffEl.textContent = `${diff >= 0 ? '+' : ''}${fmtNum(diff)}`;
    ratioEl.textContent = estValue > 0 ? `实际 / 估算 = ${(actual / estValue).toFixed(3)}x` : '估算为 0，暂无法计算比例';
  } else {
    actualEl.textContent = '未填写';
    diffEl.textContent = '-';
    ratioEl.textContent = '填入实际用量后显示偏差';
  }
}

function render(payload) {
  state.payload = payload;
  const { settings, scanResult } = payload;
  const tierLabel = scanResult.planTierLabel;

  $('tier-pill').textContent = `套餐：${tierLabel}`;
  $('fh-tier-label').textContent = tierLabel;
  $('wk-tier-label').textContent = tierLabel;
  $('pricing-editing-tier-fh').textContent = tierLabel;
  $('pricing-editing-tier-wk').textContent = tierLabel;

  // 1. 5小时窗口分页
  const fhIsReset = settings.windowMode === 'reset';
  $('fh-mode-rolling').classList.toggle('active', !fhIsReset);
  $('fh-mode-reset').classList.toggle('active', fhIsReset);
  $('fh-reset-controls').classList.toggle('hidden', !fhIsReset);
  if (settings.resetTimestampMs && !$('fh-reset-dt').value) {
    $('fh-reset-dt').value = toLocalDateTimeInput(settings.resetTimestampMs);
  }
  if (settings.actualUsageText !== undefined && $('fh-actual-usage').value !== settings.actualUsageText) {
    $('fh-actual-usage').value = settings.actualUsageText;
  }
  $('fh-range-label').textContent = `${fmtTime(scanResult.windowStartMs)} ~ ${fmtTime(scanResult.windowEndMs)}`;

  const fh = scanResult.window;
  $('fh-est-usage').textContent = fmtNum(fh.estimatedUsage);
  $('fh-tokens-compact').textContent = `${fmtInt(fh.miss)} / ${fmtInt(fh.hit)} / ${fmtInt(fh.output)}`;
  $('fh-session-count').textContent = `${fh.sessionCount} 个活跃会话 · ${fh.steps} 步`;
  $('fh-sessions-badge').textContent = `${fh.sessionCount} 个会话`;
  renderModelRows($('fh-model-tbody'), fh.byModel);
  renderSessionRows($('fh-sessions-tbody'), fh.sessions);
  updateComparisonBlock(
    fh.estimatedUsage,
    $('fh-actual-usage'),
    $('fh-actual-display'),
    $('fh-diff-usage'),
    $('fh-ratio-usage')
  );

  // 2. 周额度分页
  const wkIsReset = settings.weeklyMode === 'reset';
  $('wk-mode-rolling').classList.toggle('active', !wkIsReset);
  $('wk-mode-reset').classList.toggle('active', wkIsReset);
  $('wk-reset-controls').classList.toggle('hidden', !wkIsReset);
  if (settings.weeklyResetTimestampMs && !$('wk-reset-dt').value) {
    $('wk-reset-dt').value = toLocalDateTimeInput(settings.weeklyResetTimestampMs);
  }
  if (settings.weeklyActualUsageText !== undefined && $('wk-actual-usage').value !== settings.weeklyActualUsageText) {
    $('wk-actual-usage').value = settings.weeklyActualUsageText;
  }
  $('wk-range-label').textContent = `${fmtTime(scanResult.weeklyStartMs)} ~ ${fmtTime(scanResult.weeklyEndMs)}`;

  const wk = scanResult.weekly;
  const hasAnyWeeklyPrice = wk.byModel.some((m) => m.pricing.configured);
  $('wk-unconfigured-hint').classList.toggle('hidden', hasAnyWeeklyPrice);
  $('wk-est-usage').textContent = fmtNum(wk.estimatedUsage);
  $('wk-tokens-compact').textContent = `${fmtInt(wk.miss)} / ${fmtInt(wk.hit)} / ${fmtInt(wk.output)}`;
  $('wk-session-count').textContent = `${wk.sessionCount} 个活跃会话 · ${wk.steps} 步`;
  $('wk-sessions-badge').textContent = `${wk.sessionCount} 个会话`;
  renderModelRows($('wk-model-tbody'), wk.byModel);
  renderSessionRows($('wk-sessions-tbody'), wk.sessions);
  updateComparisonBlock(
    wk.estimatedUsage,
    $('wk-actual-usage'),
    $('wk-actual-display'),
    $('wk-diff-usage'),
    $('wk-ratio-usage')
  );

  // 3. 额度记录分页
  if (!$('rec-recorded-dt').value) {
    $('rec-recorded-dt').value = toLocalDateTimeInput(Date.now());
  }
  if ($('rec-tier').value !== settings.planTier && !state.recTierUserTouched) {
    $('rec-tier').value = settings.planTier;
  }
  if (!$('rec-fh-reset-dt').value && settings.resetTimestampMs) {
    $('rec-fh-reset-dt').value = toLocalDateTimeInput(settings.resetTimestampMs);
  }
  if (!$('rec-wk-reset-dt').value && settings.weeklyResetTimestampMs) {
    $('rec-wk-reset-dt').value = toLocalDateTimeInput(settings.weeklyResetTimestampMs);
  }
  renderRecordsList(payload.records || []);

  // 4. 全量导出分页
  const all = scanResult.all;
  $('all-est-usage').textContent = fmtNum(all.estimatedUsage);
  $('all-pricing-kind-sub').textContent =
    `${tierLabel} · ${all.pricingKind === 'weekly' ? '按周额度单价' : '按5小时单价'}`;
  $('all-miss-tokens').textContent = fmtInt(all.miss);
  $('all-hit-tokens').textContent = fmtInt(all.hit);
  $('all-out-tokens').textContent = fmtInt(all.output);
  $('all-session-count').textContent = `共 ${all.sessionCount} 个会话 · ${all.steps} 步`;
  $('all-sessions-badge').textContent = `${all.sessionCount} 个会话`;
  $('input-root-dir').value = settings.rootDir;
  $('select-all-pricing-kind').value = settings.allScopePricingKind || 'fiveHour';
  renderModelRows($('all-model-tbody'), all.byModel);
  renderSessionRows($('all-sessions-tbody'), all.sessions);

  // 4. 价格设置分页
  const isBudget = settings.planTier === 'budget_pro';
  $('tier-card-standard').classList.toggle('active', !isBudget);
  $('tier-card-budget').classList.toggle('active', isBudget);
  $('btn-copy-standard-2x').classList.toggle('hidden', !isBudget);

  state.draftFiveHour = {};
  state.draftWeekly = {};
  renderEditablePriceTable(
    $('fh-pricing-tbody'),
    scanResult.detectedFamilies,
    settings.fiveHourPrices,
    state.draftFiveHour,
    settings.planTier,
    'fiveHour'
  );
  renderEditablePriceTable(
    $('wk-pricing-tbody'),
    scanResult.detectedFamilies,
    settings.weeklyPrices,
    state.draftWeekly,
    settings.planTier,
    'weekly'
  );

  setStatus(`已扫描 ${all.sessionCount} 个会话 · 当前套餐：${tierLabel}（${fmtTime(scanResult.generatedAtMs)}）`);
}

function formatModelTokenSummary(byModel) {
  const entries = Object.entries(byModel || {});
  if (entries.length === 0) return '无记录';
  return entries
    .map(([fam, t]) => `${fam}: ${fmtInt(t.miss)}/${fmtInt(t.hit)}/${fmtInt(t.output)}`)
    .join(' | ');
}

function renderRecordsList(records) {
  const tbody = $('rec-list-tbody');
  $('rec-count-badge').textContent = `${records.length} 条记录`;
  tbody.innerHTML = '';

  if (records.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--ui-fg-muted)">暂无额度记录，填写上方重置时间与剩余额度后点击「添加到额度记录」</td></tr>';
    return;
  }

  for (const r of records) {
    const fh = r.fiveHour || {};
    const wk = r.weekly || {};
    const fhRem = fh.remainingQuota !== null && fh.remainingQuota !== undefined ? fh.remainingQuota : '-';
    const wkRem = wk.remainingQuota !== null && wk.remainingQuota !== undefined ? wk.remainingQuota : '-';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="white-space:nowrap">
        <div><strong>${escapeHtml(r.recordedAtLocal || '')}</strong></div>
        <div class="session-id">${escapeHtml(r.planTierLabel || r.planTier || '')}</div>
      </td>
      <td style="white-space:nowrap">
        <div><strong>剩余：${escapeHtml(String(fhRem))}</strong></div>
        <div class="session-id">重置：${escapeHtml(fh.resetAtLocal || '-')}</div>
      </td>
      <td style="white-space:nowrap">
        <div><strong>剩余：${escapeHtml(String(wkRem))}</strong></div>
        <div class="session-id">重置：${escapeHtml(wk.resetAtLocal || '-')}</div>
      </td>
      <td class="token-summary-cell">
        <div><strong>5h：</strong>${escapeHtml(formatModelTokenSummary(fh.byModel))}</div>
        <div><strong>周：</strong>${escapeHtml(formatModelTokenSummary(wk.byModel))}</div>
      </td>
      <td>${escapeHtml(r.note || '-')}</td>
      <td><button type="button" class="btn btn-ghost btn-sm" data-del-rec="${escapeHtml(r.id)}">删除</button></td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll('button[data-del-rec]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await apiFetch('/api/records/delete', {
        method: 'POST',
        body: JSON.stringify({ id: btn.dataset.delRec }),
      });
      if (state.payload) {
        state.payload.records = res.records;
        renderRecordsList(res.records);
      }
      setStatus('已删除该条额度记录');
    });
  });
}

function getRecordFormData() {
  const recDt = $('rec-recorded-dt').value;
  const fhDt = $('rec-fh-reset-dt').value;
  const wkDt = $('rec-wk-reset-dt').value;
  return {
    recordedAtMs: recDt ? Date.parse(recDt) : Date.now(),
    planTier: $('rec-tier').value,
    fiveHourResetMs: fhDt ? Date.parse(fhDt) : null,
    fiveHourRemaining: $('rec-fh-remaining').value.trim(),
    weeklyResetMs: wkDt ? Date.parse(wkDt) : null,
    weeklyRemaining: $('rec-wk-remaining').value.trim(),
    note: $('rec-note').value.trim(),
  };
}

function triggerTextDownload(fileName, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleRecordExport(format, mode) {
  const res = await apiFetch('/api/records/export', {
    method: 'POST',
    body: JSON.stringify({
      format,
      saveToDownloads: mode === 'downloads',
    }),
  });
  if (mode === 'downloads') {
    setStatus(`额度记录已保存到下载目录：${res.savedPath}`);
    return;
  }
  if (mode === 'copy') {
    await navigator.clipboard.writeText(res.content);
    setStatus(`已复制 ${res.fileName} 到剪贴板（不含对话隐私）`);
    return;
  }
  const body = format === 'csv' ? `\uFEFF${res.content}` : res.content;
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  triggerTextDownload(res.fileName, body, mime);
  setStatus(`已下载反推数据包：${res.fileName}`);
}

async function refreshUsage() {
  setStatus('正在扫描本地 transcript.jsonl ...');
  try {
    const payload = await apiFetch('/api/usage', { method: 'GET' });
    render(payload);
  } catch (err) {
    setStatus(`加载失败：${err.message}`, true);
  }
}

async function saveSettings(partial) {
  const payload = await apiFetch('/api/settings', {
    method: 'POST',
    body: JSON.stringify(partial),
  });
  render(payload);
  return payload;
}

async function handleExport(mode) {
  const scope = $('select-export-scope').value;
  const includeTitle = $('chk-include-title').checked;
  const res = await apiFetch('/api/export-csv', {
    method: 'POST',
    body: JSON.stringify({
      scope,
      includeTitle,
      saveToDownloads: mode === 'downloads',
    }),
  });

  if (mode === 'downloads') {
    setStatus(`已保存到下载目录：${res.savedPath}`);
    return;
  }
  if (mode === 'copy') {
    await navigator.clipboard.writeText(res.csv);
    setStatus(`已复制 ${res.fileName} 到剪贴板（${includeTitle ? '含对话名称' : '已隐藏对话名称'}）`);
    return;
  }

  triggerTextDownload(res.fileName, `\uFEFF${res.csv}`, 'text/csv;charset=utf-8');
  setStatus(`已触发下载：${res.fileName}（${includeTitle ? '含对话名称' : '已隐藏对话名称'}）`);
}

function bindEvents() {
  for (const name of TABS) {
    $(`tabbtn-${name}`).addEventListener('click', () => switchTab(name));
  }
  $('tier-pill').addEventListener('click', () => switchTab('pricing'));
  document.querySelectorAll('.goto-pricing-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab('pricing'));
  });
  $('btn-refresh').addEventListener('click', refreshUsage);

  // 5小时窗口事件
  $('fh-mode-rolling').addEventListener('click', () => saveSettings({ windowMode: 'rolling' }));
  $('fh-mode-reset').addEventListener('click', () => {
    const dtVal = $('fh-reset-dt').value;
    const ms = dtVal ? Date.parse(dtVal) : Date.now();
    $('fh-reset-dt').value = toLocalDateTimeInput(ms);
    saveSettings({ windowMode: 'reset', resetTimestampMs: ms });
  });
  $('fh-reset-dt').addEventListener('change', () => {
    const ms = Date.parse($('fh-reset-dt').value);
    if (Number.isFinite(ms)) saveSettings({ windowMode: 'reset', resetTimestampMs: ms });
  });
  $('fh-apply-countdown').addEventListener('click', () => {
    const mins = Number($('fh-countdown-min').value);
    if (!Number.isFinite(mins) || mins < 0) return;
    const resetMs = Date.now() + mins * 60_000;
    $('fh-reset-dt').value = toLocalDateTimeInput(resetMs);
    saveSettings({ windowMode: 'reset', resetTimestampMs: resetMs });
  });

  let fhActualTimer = null;
  $('fh-actual-usage').addEventListener('input', () => {
    if (state.payload) {
      updateComparisonBlock(
        state.payload.scanResult.window.estimatedUsage,
        $('fh-actual-usage'),
        $('fh-actual-display'),
        $('fh-diff-usage'),
        $('fh-ratio-usage')
      );
    }
    clearTimeout(fhActualTimer);
    fhActualTimer = setTimeout(() => {
      saveSettings({ actualUsageText: $('fh-actual-usage').value.trim() }).catch(() => {});
    }, 400);
  });
  $('fh-clear-actual').addEventListener('click', () => {
    $('fh-actual-usage').value = '';
    saveSettings({ actualUsageText: '' });
  });

  // 周额度事件
  $('wk-mode-rolling').addEventListener('click', () => saveSettings({ weeklyMode: 'rolling' }));
  $('wk-mode-reset').addEventListener('click', () => {
    const dtVal = $('wk-reset-dt').value;
    const ms = dtVal ? Date.parse(dtVal) : Date.now();
    $('wk-reset-dt').value = toLocalDateTimeInput(ms);
    saveSettings({ weeklyMode: 'reset', weeklyResetTimestampMs: ms });
  });
  $('wk-reset-dt').addEventListener('change', () => {
    const ms = Date.parse($('wk-reset-dt').value);
    if (Number.isFinite(ms)) saveSettings({ weeklyMode: 'reset', weeklyResetTimestampMs: ms });
  });
  $('wk-apply-countdown').addEventListener('click', () => {
    const hours = Number($('wk-countdown-hours').value);
    if (!Number.isFinite(hours) || hours < 0) return;
    const resetMs = Date.now() + hours * 3_600_000;
    $('wk-reset-dt').value = toLocalDateTimeInput(resetMs);
    saveSettings({ weeklyMode: 'reset', weeklyResetTimestampMs: resetMs });
  });

  let wkActualTimer = null;
  $('wk-actual-usage').addEventListener('input', () => {
    if (state.payload) {
      updateComparisonBlock(
        state.payload.scanResult.weekly.estimatedUsage,
        $('wk-actual-usage'),
        $('wk-actual-display'),
        $('wk-diff-usage'),
        $('wk-ratio-usage')
      );
    }
    clearTimeout(wkActualTimer);
    wkActualTimer = setTimeout(() => {
      saveSettings({ weeklyActualUsageText: $('wk-actual-usage').value.trim() }).catch(() => {});
    }, 400);
  });
  $('wk-clear-actual').addEventListener('click', () => {
    $('wk-actual-usage').value = '';
    saveSettings({ weeklyActualUsageText: '' });
  });

  // 全量导出事件
  $('btn-save-dir').addEventListener('click', () => {
    saveSettings({ rootDir: $('input-root-dir').value.trim() });
  });
  $('select-all-pricing-kind').addEventListener('change', () => {
    saveSettings({ allScopePricingKind: $('select-all-pricing-kind').value });
  });
  $('btn-download-csv').addEventListener('click', () => handleExport('download').catch((e) => setStatus(e.message, true)));
  $('btn-save-downloads').addEventListener('click', () => handleExport('downloads').catch((e) => setStatus(e.message, true)));
  $('btn-copy-csv').addEventListener('click', () => handleExport('copy').catch((e) => setStatus(e.message, true)));

  // 额度记录分页事件
  $('rec-set-now').addEventListener('click', () => {
    $('rec-recorded-dt').value = toLocalDateTimeInput(Date.now());
    setStatus('已将记录时间设为当前时间');
  });
  $('rec-tier').addEventListener('change', () => {
    state.recTierUserTouched = true;
  });
  $('rec-sync-windows').addEventListener('click', () => {
    const fhVal = $('fh-reset-dt').value;
    const wkVal = $('wk-reset-dt').value;
    if (fhVal) $('rec-fh-reset-dt').value = fhVal;
    if (wkVal) $('rec-wk-reset-dt').value = wkVal;
    if (state.payload?.settings?.planTier) {
      $('rec-tier').value = state.payload.settings.planTier;
    }
    setStatus('已同步窗口页的重置时间与套餐设置');
  });
  $('rec-fh-apply-cd').addEventListener('click', () => {
    const mins = Number($('rec-fh-countdown-min').value);
    if (!Number.isFinite(mins) || mins < 0) return;
    $('rec-fh-reset-dt').value = toLocalDateTimeInput(Date.now() + mins * 60_000);
  });
  $('rec-wk-apply-cd').addEventListener('click', () => {
    const hours = Number($('rec-wk-countdown-hours').value);
    if (!Number.isFinite(hours) || hours < 0) return;
    $('rec-wk-reset-dt').value = toLocalDateTimeInput(Date.now() + hours * 3_600_000);
  });
  $('rec-btn-preview').addEventListener('click', async () => {
    try {
      const form = getRecordFormData();
      const { preview } = await apiFetch('/api/records/preview', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      const box = $('rec-preview-box');
      box.classList.remove('hidden');
      box.textContent =
        `记录时间: ${preview.recordedAtLocal} | 套餐: ${preview.planTierLabel}\n` +
        `5h窗口: ${preview.fiveHour.windowStartLocal} ~ ${preview.fiveHour.windowEndLocal} | 剩余=${preview.fiveHour.remainingQuota ?? '-'}\n` +
        `  5h模型Token: ${formatModelTokenSummary(preview.fiveHour.byModel)}\n` +
        `周窗口: ${preview.weekly.windowStartLocal} ~ ${preview.weekly.windowEndLocal} | 剩余=${preview.weekly.remainingQuota ?? '-'}\n` +
        `  周模型Token: ${formatModelTokenSummary(preview.weekly.byModel)}`;
    } catch (e) {
      setStatus(e.message, true);
    }
  });
  $('rec-btn-add').addEventListener('click', async () => {
    try {
      const form = getRecordFormData();
      if (!form.fiveHourResetMs || !form.weeklyResetMs) {
        setStatus('请先填写当前的五小时重置时间与周重置时间（可用右侧倒计时换算）', true);
        return;
      }
      if (form.fiveHourRemaining === '' && form.weeklyRemaining === '') {
        setStatus('请至少填写剩余五小时额度或剩余周额度', true);
        return;
      }
      const res = await apiFetch('/api/records', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      if (state.payload) {
        state.payload.records = res.records;
        renderRecordsList(res.records);
      }
      $('rec-preview-box').classList.add('hidden');
      setStatus(`已添加额度记录（共 ${res.records.length} 条）`);
    } catch (e) {
      setStatus(e.message, true);
    }
  });
  $('rec-export-json').addEventListener('click', () => handleRecordExport('json', 'download').catch((e) => setStatus(e.message, true)));
  $('rec-export-csv').addEventListener('click', () => handleRecordExport('csv', 'download').catch((e) => setStatus(e.message, true)));
  $('rec-save-json').addEventListener('click', () => handleRecordExport('json', 'downloads').catch((e) => setStatus(e.message, true)));
  $('rec-copy-json').addEventListener('click', () => handleRecordExport('json', 'copy').catch((e) => setStatus(e.message, true)));
  $('rec-clear-all').addEventListener('click', async () => {
    const res = await apiFetch('/api/records/delete', {
      method: 'POST',
      body: JSON.stringify({ clearAll: true }),
    });
    if (state.payload) {
      state.payload.records = res.records;
      renderRecordsList(res.records);
    }
    setStatus('已清空所有额度记录');
  });

  // 价格设置事件
  $('tier-card-standard').addEventListener('click', async () => {
    await saveSettings({ planTier: 'standard_pro' });
    setStatus('已切换至正价 Pro');
  });
  $('tier-card-budget').addEventListener('click', async () => {
    await saveSettings({ planTier: 'budget_pro' });
    setStatus('已切换至低价 Pro（5小时单价默认为正价 2 倍）');
  });

  const saveAllPrices = async () => {
    await saveSettings({
      fiveHourPrices: state.draftFiveHour,
      weeklyPrices: state.draftWeekly,
    });
    setStatus('已保存当前套餐的 5 小时与周额度单价并重新计算');
  };
  $('btn-save-prices').addEventListener('click', saveAllPrices);
  $('btn-save-prices-wk').addEventListener('click', saveAllPrices);

  $('btn-reset-tier-prices').addEventListener('click', async () => {
    await saveSettings({ fiveHourPrices: {}, weeklyPrices: {} });
    setStatus('已恢复当前套餐默认价格');
  });

  $('btn-clear-weekly-prices').addEventListener('click', async () => {
    await saveSettings({ weeklyPrices: {} });
    setStatus('已清空当前套餐周额度单价');
  });

  $('btn-copy-standard-2x').addEventListener('click', async () => {
    const stdFh = state.payload?.settings?.tierPrices?.standard_pro?.fiveHour || {};
    const families = state.payload?.scanResult?.detectedFamilies || ['Neon', 'Hydrogen'];
    const doubled = {};
    for (const fam of families) {
      const base = stdFh[fam]
        || (fam === 'Neon' ? { miss: 20, hit: 0.2, output: 20 } : fam === 'Hydrogen' ? { miss: 10, hit: 0.1, output: 10 } : null);
      if (base) {
        doubled[fam] = {
          miss: Number((Number(base.miss) * 2).toFixed(6)),
          hit: Number((Number(base.hit) * 2).toFixed(6)),
          output: Number((Number(base.output) * 2).toFixed(6)),
          configured: true,
        };
      }
    }
    await saveSettings({ fiveHourPrices: doubled });
    setStatus('已按正价 Pro 5小时单价 × 2 填充到低价 Pro');
  });
}

syncColorSchemeFromHost();
bindEvents();
refreshUsage();
