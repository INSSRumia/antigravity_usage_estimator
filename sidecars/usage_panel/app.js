const state = {
  payload: null,
  activeTab: 'window',
  draftPrices: {},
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
  el.style.color = isError ? 'var(--danger)' : 'var(--fg-muted)';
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
  for (const name of ['window', 'all']) {
    const active = name === tabName;
    $(`tabbtn-${name}`).classList.toggle('active', active);
    $(`tabbtn-${name}`).setAttribute('aria-selected', String(active));
    $(`tab-${name}`).classList.toggle('active', active);
  }
}

function renderModelRows(tbody, rows) {
  tbody.innerHTML = '';
  if (!rows || rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--fg-muted)">当前范围无用量记录</td></tr>';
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
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--fg-muted)">当前范围暂无会话</td></tr>';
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

function renderPricingTable(detectedFamilies, effectiveModelPrices) {
  const tbody = $('pricing-tbody');
  tbody.innerHTML = '';
  state.draftPrices = {};

  for (const fam of detectedFamilies) {
    const p = effectiveModelPrices[fam] || { miss: 0, hit: 0, output: 0, configured: false };
    state.draftPrices[fam] = { miss: p.miss, hit: p.hit, output: p.output };

    const tr = document.createElement('tr');
    const statusHtml = fam === 'Neon'
      ? '<span class="badge badge-ok">Neon 默认</span>'
      : p.configured
        ? '<span class="badge badge-ok">已配置</span>'
        : '<span class="badge badge-warn">待配置</span>';

    tr.innerHTML = `
      <td><strong>${escapeHtml(fam)}</strong></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-fam="${escapeHtml(fam)}" data-field="miss" value="${p.miss}"></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-fam="${escapeHtml(fam)}" data-field="hit" value="${p.hit}"></td>
      <td><input type="number" min="0" step="any" class="input input-num" data-fam="${escapeHtml(fam)}" data-field="output" value="${p.output}"></td>
      <td>
        <div class="inline-row">
          ${statusHtml}
          ${fam !== 'Neon' ? `<button type="button" class="btn btn-ghost btn-sm" data-apply-neon="${escapeHtml(fam)}">套用Neon</button>` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll('input[data-fam]').forEach((input) => {
    input.addEventListener('input', () => {
      const fam = input.dataset.fam;
      const field = input.dataset.field;
      const val = Number(input.value);
      if (!state.draftPrices[fam]) state.draftPrices[fam] = { miss: 0, hit: 0, output: 0 };
      state.draftPrices[fam][field] = Number.isFinite(val) && val >= 0 ? val : 0;
    });
  });

  tbody.querySelectorAll('button[data-apply-neon]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fam = btn.dataset.applyNeon;
      state.draftPrices[fam] = { miss: 20, hit: 0.2, output: 20 };
      for (const [k, v] of Object.entries(state.draftPrices[fam])) {
        const inp = tbody.querySelector(`input[data-fam="${CSS.escape(fam)}"][data-field="${k}"]`);
        if (inp) inp.value = String(v);
      }
    });
  });
}

function updateComparisonCards() {
  if (!state.payload) return;
  const est = state.payload.scanResult.window.estimatedUsage;
  const raw = $('input-actual-usage').value.trim();
  const actual = raw !== '' ? Number(raw) : NaN;

  $('win-est-usage').textContent = fmtNum(est);
  if (Number.isFinite(actual) && actual >= 0) {
    $('win-actual-usage').textContent = fmtNum(actual);
    const diff = est - actual;
    $('win-diff-usage').textContent = `${diff >= 0 ? '+' : ''}${fmtNum(diff)}`;
    $('win-ratio-usage').textContent = est > 0 ? `实际 / 估算 = ${(actual / est).toFixed(3)}x` : '';
  } else {
    $('win-actual-usage').textContent = '未填写';
    $('win-diff-usage').textContent = '-';
    $('win-ratio-usage').textContent = '填入实际用量后显示偏差';
  }
}

function render(payload) {
  state.payload = payload;
  const { settings, scanResult } = payload;

  // 窗口控制同步
  const isReset = settings.windowMode === 'reset';
  $('mode-rolling').classList.toggle('active', !isReset);
  $('mode-reset').classList.toggle('active', isReset);
  $('reset-controls').classList.toggle('hidden', !isReset);
  if (settings.resetTimestampMs && !$('input-reset-dt').value) {
    $('input-reset-dt').value = toLocalDateTimeInput(settings.resetTimestampMs);
  }
  if (settings.actualUsageText !== undefined && $('input-actual-usage').value !== settings.actualUsageText) {
    $('input-actual-usage').value = settings.actualUsageText;
  }

  $('window-range-label').textContent =
    `${fmtTime(scanResult.windowStartMs)} ~ ${fmtTime(scanResult.windowEndMs)}`;

  const w = scanResult.window;
  $('win-tokens-compact').textContent = `${fmtInt(w.miss)} / ${fmtInt(w.hit)} / ${fmtInt(w.output)}`;
  $('win-session-count').textContent = `${w.sessionCount} 个活跃会话 · ${w.steps} 步`;
  $('win-sessions-badge').textContent = `${w.sessionCount} 个会话`;
  renderModelRows($('win-model-tbody'), w.byModel);
  renderSessionRows($('win-sessions-tbody'), w.sessions);
  updateComparisonCards();

  // 全量分页
  const a = scanResult.all;
  $('all-est-usage').textContent = fmtNum(a.estimatedUsage);
  $('all-miss-tokens').textContent = fmtInt(a.miss);
  $('all-hit-tokens').textContent = fmtInt(a.hit);
  $('all-out-tokens').textContent = fmtInt(a.output);
  $('all-session-count').textContent = `共 ${a.sessionCount} 个会话 · ${a.steps} 步`;
  $('all-sessions-badge').textContent = `${a.sessionCount} 个会话`;
  $('input-root-dir').value = settings.rootDir;

  renderPricingTable(scanResult.detectedFamilies, settings.modelPrices);
  renderModelRows($('all-model-tbody'), a.byModel);
  renderSessionRows($('all-sessions-tbody'), a.sessions);

  setStatus(`已扫描 ${a.sessionCount} 个会话（更新于 ${fmtTime(scanResult.generatedAtMs)}）`);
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
  const current = state.payload?.settings || {};
  const body = {
    rootDir: partial.rootDir ?? current.rootDir,
    modelPrices: partial.modelPrices ?? state.draftPrices,
    windowMode: partial.windowMode ?? current.windowMode ?? 'rolling',
    resetTimestampMs: partial.resetTimestampMs !== undefined ? partial.resetTimestampMs : current.resetTimestampMs,
    actualUsageText: partial.actualUsageText ?? $('input-actual-usage').value.trim(),
  };
  const payload = await apiFetch('/api/settings', {
    method: 'POST',
    body: JSON.stringify(body),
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

  const blob = new Blob([`\uFEFF${res.csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = res.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`已触发下载：${res.fileName}（${includeTitle ? '含对话名称' : '已隐藏对话名称'}）`);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function bindEvents() {
  $('tabbtn-window').addEventListener('click', () => switchTab('window'));
  $('tabbtn-all').addEventListener('click', () => switchTab('all'));
  $('btn-refresh').addEventListener('click', refreshUsage);
  $('btn-goto-pricing').addEventListener('click', () => {
    switchTab('all');
    $('pricing-card').scrollIntoView({ behavior: 'smooth' });
  });

  $('mode-rolling').addEventListener('click', () => saveSettings({ windowMode: 'rolling' }));
  $('mode-reset').addEventListener('click', () => {
    const dtVal = $('input-reset-dt').value;
    const ms = dtVal ? Date.parse(dtVal) : Date.now();
    $('input-reset-dt').value = toLocalDateTimeInput(ms);
    saveSettings({ windowMode: 'reset', resetTimestampMs: ms });
  });

  $('input-reset-dt').addEventListener('change', () => {
    const ms = Date.parse($('input-reset-dt').value);
    if (Number.isFinite(ms)) {
      saveSettings({ windowMode: 'reset', resetTimestampMs: ms });
    }
  });

  $('btn-apply-countdown').addEventListener('click', () => {
    const mins = Number($('input-countdown-min').value);
    if (!Number.isFinite(mins) || mins < 0) return;
    const resetMs = Date.now() + mins * 60_000;
    $('input-reset-dt').value = toLocalDateTimeInput(resetMs);
    saveSettings({ windowMode: 'reset', resetTimestampMs: resetMs });
  });

  let actualTimer = null;
  $('input-actual-usage').addEventListener('input', () => {
    updateComparisonCards();
    clearTimeout(actualTimer);
    actualTimer = setTimeout(() => {
      saveSettings({ actualUsageText: $('input-actual-usage').value.trim() }).catch(() => {});
    }, 450);
  });

  $('btn-clear-actual').addEventListener('click', () => {
    $('input-actual-usage').value = '';
    updateComparisonCards();
    saveSettings({ actualUsageText: '' });
  });

  $('btn-save-prices').addEventListener('click', async () => {
    await saveSettings({ modelPrices: state.draftPrices });
    setStatus('模型单价已保存并重新统计');
  });

  $('btn-reset-prices').addEventListener('click', async () => {
    const resetMap = {};
    for (const fam of state.payload?.scanResult?.detectedFamilies || ['Neon']) {
      resetMap[fam] = fam === 'Neon' ? { miss: 20, hit: 0.2, output: 20 } : { miss: 0, hit: 0, output: 0 };
    }
    await saveSettings({ modelPrices: resetMap });
    setStatus('已恢复默认单价（Neon: 20/0.2/20，其他模型: 0）');
  });

  $('btn-save-dir').addEventListener('click', async () => {
    await saveSettings({ rootDir: $('input-root-dir').value.trim() });
  });

  $('btn-download-csv').addEventListener('click', () => handleExport('download').catch((e) => setStatus(e.message, true)));
  $('btn-save-downloads').addEventListener('click', () => handleExport('downloads').catch((e) => setStatus(e.message, true)));
  $('btn-copy-csv').addEventListener('click', () => handleExport('copy').catch((e) => setStatus(e.message, true)));
}

bindEvents();
refreshUsage();
