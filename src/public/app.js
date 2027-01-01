import { escapeHtml, renderMarkdown } from './markdown.js';
import { renderDiffFileHtml } from './diff.js';
import { VoiceController, listSpeechVoices } from './voice.js';
import { WebTuiController } from './tui.js';

const SLASH_COMMANDS = [
  { cmd: '/plan', desc: 'Draft an Implementation Plan artifact with Mermaid diagram' },
  { cmd: '/ask', desc: 'Ask a read-only question without editing files' },
  { cmd: '/agent', desc: 'Switch to Agent mode for edits and tool calls' },
  { cmd: '/diff', desc: 'Inspect Git changes and open the Review tab' },
  { cmd: '/review', desc: 'Open side-by-side Review panel' },
  { cmd: '/schedule', desc: 'Open Scheduled Prompts panel (cron, interval, one-off)' },
  { cmd: '/ui tui', desc: 'Switch to Terminal UI (TUI) mode' },
  { cmd: '/ui chat', desc: 'Switch to Chat UI mode' },
  { cmd: '/voice', desc: 'Start or stop Live Voice mode (F6, MintRealtimeVoiceSecret)' },
  { cmd: '/voice dictate', desc: 'Toggle voice dictation (F5, AiService/StreamStt)' },
  { cmd: '/voice live', desc: 'Toggle two-way Live Voice session (grok-voice-3.0)' },
  { cmd: '/record', desc: 'Alias for voice dictation (F5)' },
  { cmd: '/usage', desc: 'Show Cursor plan usage pools (Auto / API / On-Demand)' },
  { cmd: '/models', desc: 'List available Cursor / Grok Build models' },
  { cmd: '/workflow', desc: 'Simulate or open Grok Build dynamic workflow runs' },
  { cmd: '/auth', desc: 'Open gRPC & Auth Keychain inspector' },
  { cmd: '/hub', desc: 'Open Hub Manager (daemon, processes, workspaces, logs)' },
  { cmd: '/theme', desc: 'Toggle Dark / Light theme' },
  { cmd: '/new', desc: 'Start a new conversation thread' },
  { cmd: '/cloud', desc: 'Show Grok Build cloud send command (&)' },
];

const PARITY_MATRIX = [
  { area: 'Server & Auth', feature: 'Loopback-only HTTP server (:4400) + --hub-port', agy: 'agy --hub', cursor: 'Built (127.0.0.1 + --hub-port)', status: 'Parity' },
  { area: 'Server & Auth', feature: '#t=<token> bootstrap auth cleared from URL bar', agy: 'agy --hub', cursor: 'Built (HttpOnly SameSite=Strict)', status: 'Parity' },
  { area: 'Server & Auth', feature: 'Host & Origin guard + ssh -L port-match guide', agy: 'agy --hub', cursor: 'Built (401/403 + copy cmd)', status: 'Parity' },
  { area: 'Server & Auth', feature: 'macOS Keychain & Safe Storage v10 decryption', agy: 'OS keyring OAuth', cursor: 'Built (cursor-user + Cursor Key/Cursor)', status: 'Extended' },
  { area: 'UI Modes', feature: 'Dual Chat UI & TUI + Default UI setting', agy: 'CLI TUI / --hub', cursor: 'Built (Web Chat + Web TUI + cursor-hub --tui)', status: 'Extended' },
  { area: 'Automation', feature: 'Scheduled Prompts (interval / cron / one-off)', agy: '/schedule', cursor: 'Built (PromptScheduler + Run Now + SSE)', status: 'Parity' },
  { area: 'Chat Canvas', feature: 'Collapsible left rail, project-grouped threads, filters', agy: 'agy --hub', cursor: 'Built (All / Active / Needs you)', status: 'Parity' },
  { area: 'Chat Canvas', feature: 'Split conversation view (Ctrl+D)', agy: 'agy --hub', cursor: 'Built (dual thread panes)', status: 'Parity' },
  { area: 'Chat Canvas', feature: 'Slash commands (/), @ file mentions, thinking, tools', agy: 'agy --hub', cursor: 'Built (live autocomplete)', status: 'Parity' },
  { area: 'Chat Canvas', feature: 'Model, effort, mode (Agent/Plan/Ask), permissions', agy: 'agy --hub', cursor: 'Built (CLI + gRPC + Grok 2.0)', status: 'Parity' },
  { area: 'Voice & Live', feature: 'Voice Dictation (F5 / Ctrl+Shift+Space / /record)', agy: '/voice dictate (F5)', cursor: 'Built (AiService/StreamStt + Browser fallback)', status: 'Extended' },
  { area: 'Voice & Live', feature: 'Two-Way Live Voice Mode (F6 / /voice live)', agy: '/voice live (F6)', cursor: 'Built (MintRealtimeVoiceSecret → grok-voice-3.0 WS relay)', status: 'Extended' },
  { area: 'Voice & Live', feature: 'Optional unary STT / TTS RPCs', agy: 'Desktop TTS', cursor: 'Built (TranscribeAudio & TextToSpeech, Pro-gated)', status: 'Extended' },
  { area: 'Side Panel', feature: 'Overview panel (Ctrl+Alt+O) + Customize Sections', agy: 'agy --hub', cursor: 'Built (persisted in config.json)', status: 'Parity' },
  { area: 'Side Panel', feature: 'Tabbed panel, resize, maximize (Ctrl+Shift+M), reopen', agy: 'agy --hub', cursor: 'Built (+ floating mini-composer)', status: 'Parity' },
  { area: 'Side Panel', feature: 'Review diffs (Uncommitted/Branch, Split/Stacked, stage/commit)', agy: 'agy --hub', cursor: 'Built (real git + inline comments)', status: 'Parity' },
  { area: 'Side Panel', feature: 'Workspace file tree, quick search, code viewer, Quote', agy: 'agy --hub', cursor: 'Built (path-jailed reader)', status: 'Parity' },
  { area: 'Side Panel', feature: 'Integrated multi-tab Terminal', agy: 'agy --hub', cursor: 'Built (SSE streaming shell)', status: 'Parity' },
  { area: 'Side Panel', feature: 'Rendered Markdown Artifacts + Mermaid + Approve/PDF', agy: 'agy --hub', cursor: 'Built (SVG flowchart + print)', status: 'Parity' },
  { area: 'Hub Daemon', feature: 'Stray process & stale binary scanner + cleanup', agy: 'pengzuhao/agy-hub', cursor: 'Built (ps + inode check)', status: 'Parity' },
  { area: 'Hub Daemon', feature: '--add-dir management, auto-discover, adopt/ignore', agy: 'pengzuhao/agy-hub', cursor: 'Built (storage.json + repo scan)', status: 'Parity' },
  { area: 'Hub Daemon', feature: 'Live redacted daemon logs tail / clear', agy: 'pengzuhao/agy-hub', cursor: 'Built (5 MB rotation + regex scrub)', status: 'Parity' },
  { area: 'Cursor Native', feature: 'Connect-RPC / gRPC inspector & 5-byte envelope codec', agy: 'N/A', cursor: 'Built (api2.cursor.sh + Jyh checksum)', status: 'Extended' },
  { area: 'Cursor Native', feature: 'DashboardService usage pools (Auto / API / On-Demand)', agy: '/usage (5h/weekly)', cursor: 'Built (monthly % + bonus fix)', status: 'Extended' },
  { area: 'Cursor Native', feature: 'cursor-sdk-bridge (sdk.v1) ready-line manager', agy: 'N/A', cursor: 'Built (src/sdk-bridge.mjs)', status: 'Extended' },
  { area: 'Desktop Only', feature: 'Embedded side-panel Chrome browser & VSIX reload', agy: 'Desktop App only', cursor: 'N/A (matches agy --hub scope)', status: 'Scope match' },
];

const state = {
  status: null,
  threads: [],
  activeThreadId: null,
  activeThread: null,
  splitThreadId: null,
  splitOpen: false,
  filter: 'all',
  models: [],
  usage: null,
  tabs: [],
  activeTabId: null,
  closedTabs: [],
  reviewState: { mode: 'uncommitted', viewMode: 'stacked', ignoreWhitespace: false, query: '', activeFile: null, data: null },
  filesState: { tree: [], activePath: null, content: '', search: '' },
  termState: { sessions: [], activeTermId: null, outputs: {} },
  artifactView: { activeId: null, mode: 'preview' },
  isStreaming: false,
  streamDraft: { thinking: '', text: '', toolCalls: [] },
  acItems: [],
  acIndex: 0,
  acMode: null,
};

const $ = (id) => document.getElementById(id);

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('toast-stack').appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

const VOICE_TRANSPORT_LABELS = {
  idle: 'Cursor gRPC',
  'cursor-stream-stt': 'StreamStt (gRPC)',
  'cursor-realtime-ws': 'grok-voice-3.0 (WS)',
  'cursor-tts': 'TextToSpeech (gRPC)',
  'browser-speech': 'Browser Speech',
  simulated: 'No Cursor Token',
};

function updateVoiceWaveform(levels) {
  const bars = document.querySelectorAll('#live-waveform span');
  if (!bars.length || !levels?.length) return;
  for (let i = 0; i < bars.length; i++) {
    const val = levels[Math.min(levels.length - 1, i * 2)] || 0;
    const h = Math.max(4, Math.min(22, Math.round(4 + (val / 255) * 18)));
    bars[i].style.height = `${h}px`;
  }
}

function updateVoiceUi(vs) {
  const dicBtn = $('btn-voice-dictate');
  const liveBtn = $('btn-voice-live');
  const bar = $('live-voice-bar');
  const statusEl = $('live-voice-status');
  const transportEl = $('live-voice-transport');
  const transcriptEl = $('live-voice-transcript');
  const simBtn = $('btn-live-sim-turn');
  const muteBtn = $('btn-live-mute');

  if (dicBtn) {
    dicBtn.classList.toggle('recording', Boolean(vs.dictating));
    dicBtn.title = vs.dictating
      ? `Stop dictation (${VOICE_TRANSPORT_LABELS[vs.transport] || 'Active'}) — F5`
      : 'Voice dictation (F5 / Ctrl+Shift+Space — Cursor StreamStt)';
  }
  if (liveBtn) {
    liveBtn.classList.toggle('active', Boolean(vs.liveActive));
  }
  if (!bar) return;

  bar.classList.toggle('hidden', !vs.liveActive);
  bar.classList.toggle('speaking', vs.liveStatus === 'speaking');
  bar.classList.toggle('muted', vs.liveStatus === 'muted');
  bar.classList.toggle('simulated', vs.liveStatus === 'simulated');
  bar.classList.toggle('animating', vs.liveActive && !vs.muted && (vs.liveStatus === 'listening' || vs.liveStatus === 'speaking' || vs.liveStatus === 'thinking'));

  const statusLabels = {
    idle: 'Idle',
    listening: 'Listening',
    thinking: 'Thinking',
    speaking: 'Speaking',
    muted: 'Muted',
    simulated: 'Simulated Mic',
  };
  if (statusEl) statusEl.textContent = statusLabels[vs.liveStatus] || vs.liveStatus;
  if (transportEl) {
    const label = VOICE_TRANSPORT_LABELS[vs.transport] || 'Cursor gRPC';
    transportEl.textContent = vs.voiceId && vs.transport === 'cursor-realtime-ws' ? `${label} · ${vs.voiceId}` : label;
  }
  if (transcriptEl && vs.lastTranscript) transcriptEl.textContent = vs.lastTranscript;
  if (simBtn) simBtn.classList.toggle('hidden', !vs.simulatedMic);
  if (muteBtn) muteBtn.textContent = vs.muted ? 'Unmute' : 'Mute';
  if (state.uiMode === 'tui' && typeof tui !== 'undefined') tui.render();
}

const voice = new VoiceController({
  getConfig: () => state.status?.config || {},
  getComposerValue: () => (state.uiMode === 'tui' ? $('tui-input')?.value : $('composer-input')?.value) || '',
  onTranscript: (text) => {
    const input = state.uiMode === 'tui' ? $('tui-input') : $('composer-input');
    if (input) {
      input.value = text;
      input.focus();
    }
  },
  onLivePrompt: (text) => {
    sendPrompt(text);
  },
  onLiveToolCall: async ({ request }) => {
    const reply = await sendPrompt(request || 'Summarize git status in this workspace');
    return reply || 'Completed agent request.';
  },
  onLevel: updateVoiceWaveform,
  onStateChange: updateVoiceUi,
  onToast: toast,
});

const tui = new WebTuiController({
  getState: () => state,
  getVoiceState: () => voice.getState(),
  sendPrompt: (p) => sendPrompt(p),
  voice,
  onSwitchUi: (mode) => switchUiMode(mode),
  onOpenTab: (t) => openTab(t),
  onApi: (url, opts) => api(url, opts),
  onToast: toast,
  onSelectThread: (id) => selectThread(id),
});

let scheduleEs = null;
function startScheduleStream() {
  if (scheduleEs) return;
  try {
    scheduleEs = new EventSource('/api/hub/schedules/stream');
    scheduleEs.addEventListener('schedule', async (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (data.type === 'completed') {
        toast(`Scheduled prompt "${data.name}" finished`, 'ok');
        const tr = await api('/api/threads').catch(() => ({ threads: state.threads }));
        state.threads = tr.threads;
        renderThreadsList();
        if (state.uiMode === 'tui') { await tui.refreshSchedules(); tui.render(); }
      } else if (data.type === 'error') {
        toast(`Scheduled prompt "${data.name}" failed: ${data.error}`, 'err');
      }
    });
  } catch { /* ignore */ }
}

function switchUiMode(mode, { persist = false } = {}) {
  const next = mode === 'tui' ? 'tui' : 'chat';
  state.uiMode = next;
  $('btn-ui-chat')?.classList.toggle('active', next === 'chat');
  $('btn-ui-tui')?.classList.toggle('active', next === 'tui');
  $('primary-chat-pane')?.classList.toggle('hidden', next === 'tui');
  $('tui-pane')?.classList.toggle('hidden', next !== 'tui');
  if (next === 'tui') {
    tui.mount($('tui-pane'));
    tui.refreshSchedules().then(() => tui.render());
    setTimeout(() => $('tui-input')?.focus(), 50);
  } else {
    renderMessages();
    setTimeout(() => $('composer-input')?.focus(), 50);
  }
  if (persist) {
    api('/api/config', { method: 'PATCH', body: JSON.stringify({ defaultUi: next }) })
      .then((cfg) => { if (state.status) state.status.config = cfg; })
      .catch(() => {});
  }
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (res.status === 401 && !url.includes('/api/auth/bootstrap')) {
    $('auth-gate').classList.remove('hidden');
    throw new Error('Authentication required');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

// ---------- Bootstrap Auth (#t=<token>) ----------
async function ensureAuthenticated() {
  const hash = window.location.hash || '';
  const m = hash.match(/#t=([A-Za-z0-9._~-]+)/);
  if (m) {
    try {
      await api('/api/auth/bootstrap', { method: 'POST', body: JSON.stringify({ token: m[1] }) });
      // Clear #t= from URL bar just like agy --hub
      history.replaceState(null, '', window.location.pathname + window.location.search);
      return true;
    } catch (err) {
      toast(err.message, 'err');
    }
  }
  try {
    await api('/api/config');
    return true;
  } catch {
    $('auth-gate').classList.remove('hidden');
    return false;
  }
}

// ---------- Theme ----------
function applyTheme(pref) {
  let theme = pref || 'dark';
  if (theme === 'auto') {
    theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.dataset.theme = theme;
  const icon = $('theme-icon-svg');
  if (icon) {
    icon.innerHTML =
      theme === 'light'
        ? '<circle cx="12" cy="12" r="4.5"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.05" y2="7.05"/><line x1="16.95" y1="16.95" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.05" y2="16.95"/><line x1="16.95" y1="7.05" x2="19.07" y2="4.93"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
}

// ---------- Data Loading ----------
async function refreshAll() {
  const [status, threadsRes, modelsRes, usageRes] = await Promise.all([
    api('/api/status'),
    api('/api/threads'),
    api('/api/models').catch(() => ({ models: [{ id: 'auto', label: 'Auto' }] })),
    api('/api/usage').catch(() => null),
  ]);
  state.status = status;
  state.threads = threadsRes.threads || [];
  state.models = modelsRes.models || [];
  state.usage = usageRes;

  applyTheme(status.config?.theme || 'dark');
  document.body.classList.toggle('wide-chat', status.config?.conversationWidth === 'wide');

  renderTopAndFooter();
  renderModels();
  renderThreadsList();
  renderOverview();
  startScheduleStream();

  if (!state.activeThreadId && state.threads.length > 0) {
    await selectThread(state.threads[0].id);
  } else if (state.activeThreadId) {
    await selectThread(state.activeThreadId, false);
  }
  if (!state.uiMode) {
    switchUiMode(status.config?.defaultUi || 'chat');
  } else if (state.uiMode === 'tui') {
    tui.render();
  }
}

function renderTopAndFooter() {
  const s = state.status;
  if (!s) return;
  const wsName = (s.activeWorkspace || '').split('/').filter(Boolean).pop() || 'workspace';
  $('crumb-workspace').textContent = wsName;
  $('composer-port-label').textContent = `127.0.0.1:${s.port}`;

  if (s.git?.isRepo && s.git.branch) {
    $('branch-pill').classList.remove('hidden');
    $('branch-name').textContent = s.git.branch;
    $('ov-git-delta').innerHTML = `<span class="add">+${s.git.totals?.added || 0}</span> <span class="del">-${s.git.totals?.deleted || 0}</span>`;
  } else {
    $('branch-pill').classList.add('hidden');
    $('ov-git-delta').innerHTML = `<span class="muted">No git</span>`;
  }

  const bp = $('backend-pill');
  const eff = s.backendEffective || 'sim';
  bp.textContent = eff === 'sim' ? 'SIMULATED' : eff.toUpperCase();
  bp.className = `mode-badge ${eff === 'sim' ? 'sim' : eff === 'grpc' ? 'grpc' : 'live'}`;

  $('auth-dot').className = `status-dot ${s.auth?.authenticated ? 'ok' : 'warn'}`;
  $('auth-label').textContent = s.auth?.authenticated ? (s.auth.email || 'Authenticated') : 'No live token';
  $('auth-sub').textContent = s.auth?.authenticated ? s.auth.sourceLabel : 'Using Simulation · Open Auth';
  $('ov-auth-meta').textContent = s.auth?.authenticated ? 'Ready' : 'Sim';
  $('ov-hub-meta').textContent = s.strayCount > 0 ? `${s.strayCount} stray` : `PID ${s.pid}`;
  if (s.strayCount > 0) {
    $('sidebar-stray-badge').textContent = String(s.strayCount);
    $('sidebar-stray-badge').classList.remove('hidden');
  } else {
    $('sidebar-stray-badge').classList.add('hidden');
  }

  if (state.usage?.normalized) {
    const u = state.usage.normalized;
    const pool = u.pools?.[0];
    $('quota-pill-text').textContent = pool ? `${pool.percentLeft}% left${state.usage.simulated ? ' (sim)' : ''}` : u.planName;
    $('quota-ring-dot').style.background = pool && pool.percentUsed > 85 ? 'var(--err)' : pool && pool.percentUsed > 65 ? 'var(--warn)' : 'var(--ok)';
    $('btn-quota-pill').classList.toggle('hidden', s.config?.showQuotaIndicator === false);
  }

  $('sel-backend').value = s.config?.backend || 'auto';
}

function renderModels() {
  const sel = $('sel-model');
  const prev = sel.value || state.activeThread?.model || state.status?.config?.defaultModel || 'auto';
  sel.innerHTML = state.models
    .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`)
    .join('');
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function renderThreadsList() {
  const list = $('threads-list');
  const filtered = state.threads.filter((t) => {
    if (state.filter === 'active') return t.status === 'running' || t.id === state.activeThreadId;
    if (state.filter === 'needs-you') return t.needsAttention || t.status === 'error';
    return true;
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="muted" style="padding:14px 8px;font-size:12px;">No conversations match "${escapeHtml(state.filter)}".</div>`;
    return;
  }

  const groups = new Map();
  for (const t of filtered) {
    const key = t.workspace || 'default';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }

  list.innerHTML = [...groups.entries()]
    .map(([ws, items]) => {
      const wsName = ws.split('/').filter(Boolean).pop() || ws;
      const rows = items
        .map((t) => {
          const active = t.id === state.activeThreadId ? 'active' : '';
          const dotCls = t.status === 'running' ? 'running' : t.status === 'error' ? 'err' : t.pinned ? 'ok' : '';
          return `<div class="thread-item ${active}" data-thread-id="${escapeHtml(t.id)}">
            ${dotCls ? `<span class="status-dot ${dotCls}"></span>` : ''}
            <div class="thread-main">
              <div class="thread-title">${t.pinned ? '★ ' : ''}${escapeHtml(t.title)}</div>
              <div class="thread-meta"><span>${escapeHtml(t.model || 'auto')}</span><span>·</span><span>${t.messageCount} msgs</span></div>
            </div>
            <div class="thread-actions">
              <button class="icon-btn-sm" data-thread-pin="${escapeHtml(t.id)}" title="${t.pinned ? 'Unpin' : 'Pin'}">★</button>
              <button class="icon-btn-sm" data-thread-fork="${escapeHtml(t.id)}" title="Fork">⑂</button>
              <button class="icon-btn-sm" data-thread-del="${escapeHtml(t.id)}" title="Delete">×</button>
            </div>
          </div>`;
        })
        .join('');
      return `<div class="ws-group-label"><span>${escapeHtml(wsName)}</span><span>${items.length}</span></div>${rows}`;
    })
    .join('');
}

async function selectThread(id, rerenderList = true) {
  const t = await api(`/api/threads/${encodeURIComponent(id)}`);
  state.activeThreadId = t.id;
  state.activeThread = t;
  $('crumb-title').textContent = t.title;
  $('sel-mode').value = t.mode || 'agent';
  $('sel-effort').value = t.effort || 'high';
  $('sel-permission').value = t.permission || 'auto-review';
  if ([...$('sel-model').options].some((o) => o.value === t.model)) $('sel-model').value = t.model;

  if (rerenderList) renderThreadsList();
  renderMessages();
  renderPendingChips();
  renderOverview();
  if (state.splitOpen) renderSplitPane();
}

function renderPendingChips() {
  const wrap = $('pending-chips');
  const pending = (state.activeThread?.comments || []).filter((c) => c.pending);
  if (pending.length === 0) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = pending
    .map(
      (c) => `<span class="comment-chip" title="${escapeHtml(c.text)}">
        <span>${escapeHtml(c.file)}:${c.line || ''} — ${escapeHtml(c.text.slice(0, 34))}${c.text.length > 34 ? '…' : ''}</span>
        <button data-del-comment="${escapeHtml(c.id)}" aria-label="Remove comment">×</button>
      </span>`
    )
    .join('');
}

function renderMessages() {
  if (state.uiMode === 'tui') { tui.render(); }
  const container = $('messages-container');
  const msgs = state.activeThread?.messages || [];
  const artifacts = state.activeThread?.artifacts || [];

  let html = '';
  if (msgs.length === 0) {
    html += `<div class="welcome-card">
      <h2>What are we building today?</h2>
      <p class="muted" style="margin:0;">Drive Cursor / Grok Build CLI, ACP, or direct Connect-RPC calls from one local browser workspace.</p>
      <div class="starter-grid">
        <button class="starter-btn" data-starter="/plan Design a macOS Keychain token refresher"><strong>/plan Architecture</strong><span>Generate a plan artifact with Mermaid</span></button>
        <button class="starter-btn" data-starter="/usage"><strong>/usage Plan Quotas</strong><span>Inspect Auto / API / On-Demand pools</span></button>
        <button class="starter-btn" data-starter="/diff"><strong>/diff Review Changes</strong><span>Open Git diffs &amp; commit controls</span></button>
        <button class="starter-btn" data-starter="/workflow Audit repository layout and tests"><strong>/workflow Multi-agent</strong><span>Simulate dynamic workflow subagents</span></button>
      </div>
    </div>`;
  } else {
    html += msgs.map((m) => renderSingleMessage(m, artifacts)).join('');
  }

  if (state.isStreaming) {
    const d = state.streamDraft;
    html += `<div class="msg msg-assistant">
      <div class="msg-role-row"><span class="status-dot running"></span><span class="msg-role-name">Cursor / Grok Build</span><span>streaming…</span></div>
      ${d.thinking ? `<details class="thinking-box" open><summary>Thinking…</summary><div class="thinking-content">${escapeHtml(d.thinking)}</div></details>` : ''}
      ${d.toolCalls.map(renderToolCard).join('')}
      <div class="msg-body">${renderMarkdown(d.text || '…')}</div>
    </div>`;
  }

  container.innerHTML = html;
  const scroller = $('messages-scroll');
  scroller.scrollTop = scroller.scrollHeight;
}

function renderToolCard(tc) {
  const argsText = typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {});
  return `<details class="tool-card">
    <summary>
      <span class="status-dot ${tc.isError ? 'err' : 'ok'}"></span>
      <span class="tool-name">${escapeHtml(tc.toolName || 'tool')}</span>
      <span class="tool-args">${escapeHtml(argsText)}</span>
      ${tc.durationMs != null ? `<span class="tool-dur">${tc.durationMs}ms</span>` : ''}
    </summary>
    <pre class="tool-output">${escapeHtml(tc.output || '(no output)')}</pre>
  </details>`;
}

function renderSingleMessage(m, artifacts = []) {
  if (m.role === 'user') {
    const cmts = m.attachedComments?.length
      ? `<div style="margin-top:6px;font-size:11px;color:var(--accent);font-family:var(--font-mono);">${m.attachedComments.length} inline comment(s) attached</div>`
      : '';
    return `<div class="msg msg-user"><div class="msg-body">${escapeHtml(m.content)}</div>${cmts}</div>`;
  }

  const artCards = (m.artifactIds || [])
    .map((aid) => artifacts.find((a) => a.id === aid))
    .filter(Boolean)
    .map(
      (a) => `<div class="artifact-inline-card">
        <div class="turn-changes-info">
          <span class="tag ${a.status === 'approved' ? 'ok' : 'accent'}">${escapeHtml(a.status || 'artifact')}</span>
          <strong>${escapeHtml(a.title)}</strong>
          <span class="muted" style="font-family:var(--font-mono);font-size:11px;">${escapeHtml(a.filename || '')}</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn-secondary btn-xs" data-open-artifact="${escapeHtml(a.id)}">Open</button>
          ${a.status !== 'approved' ? `<button class="btn-primary btn-xs" data-approve-artifact="${escapeHtml(a.id)}">Proceed</button>` : ''}
        </div>
      </div>`
    )
    .join('');

  const changesCard = m.turnChanges
    ? `<div class="turn-changes-card">
        <div class="turn-changes-info">
          <strong>${m.turnChanges.files?.length || 0} file(s) changed</strong>
          <span class="delta-pair"><span class="add">+${m.turnChanges.totals?.added || 0}</span> <span class="del">-${m.turnChanges.totals?.deleted || 0}</span></span>
        </div>
        <button class="btn-secondary btn-xs" data-open-tab="review">Review</button>
      </div>`
    : '';

  return `<div class="msg msg-assistant">
    <div class="msg-role-row">
      <span class="msg-role-name">Cursor / Grok Build</span>
      ${m.simulated ? '<span class="tag warn">SIM</span>' : m.backend ? `<span class="tag ok">${escapeHtml(m.backend.toUpperCase())}</span>` : ''}
      ${m.durationMs ? `<span>${(m.durationMs / 1000).toFixed(2)}s</span>` : ''}
    </div>
    ${m.thinking ? `<details class="thinking-box"><summary>Thought process</summary><div class="thinking-content">${escapeHtml(m.thinking)}</div></details>` : ''}
    ${(m.toolCalls || []).map(renderToolCard).join('')}
    <div class="msg-body">${renderMarkdown(m.content)}</div>
    ${artCards}
    ${changesCard}
  </div>`;
}

// ---------- Overview Panel ----------
function renderOverview() {
  const secCfg = state.status?.config?.overviewSections || {};
  const wrap = $('overview-sections');
  const t = state.activeThread;
  const parts = [];

  if (secCfg.subagents !== false && t?.subagents?.length) {
    parts.push(`<div>
      <div class="ov-section-title">Subagents (${t.subagents.length})</div>
      ${t.subagents.map((sa) => `<div class="ov-list-item" data-open-tab="workflows"><span><span class="status-dot ${sa.status === 'running' ? 'running' : 'ok'}" style="display:inline-block;margin-right:6px;"></span>${escapeHtml(sa.name)}</span><span class="ov-row-meta">${escapeHtml(sa.status)}</span></div>`).join('')}
    </div>`);
  }
  if (secCfg.artifacts !== false && t?.artifacts?.length) {
    parts.push(`<div>
      <div class="ov-section-title">Artifacts (${t.artifacts.length})</div>
      ${t.artifacts.map((a) => `<div class="ov-list-item" data-open-artifact="${escapeHtml(a.id)}"><span>${escapeHtml(a.title)}</span><span class="ov-row-meta">${escapeHtml(a.status === 'approved' ? '✓' : 'open')}</span></div>`).join('')}
    </div>`);
  }
  if (secCfg.modifiedFiles && state.status?.git?.files?.length) {
    parts.push(`<div>
      <div class="ov-section-title">Modified Files (${state.status.git.files.length})</div>
      ${state.status.git.files.slice(0, 6).map((f) => `<div class="ov-list-item" data-open-tab="review"><span>${escapeHtml(f.path.split('/').pop())}</span><span class="delta-pair"><span class="add">+${f.added}</span></span></div>`).join('')}
    </div>`);
  }
  if (parts.length === 0) {
    parts.push(`<div class="muted" style="font-size:11.5px;padding:6px;">Run <code>/plan</code> or <code>/workflow</code> to populate Artifacts and Subagents here.</div>`);
  }
  wrap.innerHTML = parts.join('');
}

// ---------- Sending Messages (SSE Streaming) ----------
async function sendPrompt(overridePrompt = null) {
  const input = $('composer-input');
  const rawPrompt = overridePrompt !== null ? overridePrompt : input.value.trim();

  // Client-side instant slash helpers
  if (rawPrompt === '/review' || rawPrompt === '/diff') {
    input.value = '';
    openTab('review');
    if (rawPrompt === '/review') return;
  }
  if (rawPrompt === '/auth') { input.value = ''; openTab('grpc'); return; }
  if (rawPrompt === '/hub') { input.value = ''; openTab('hub'); return; }
  if (rawPrompt === '/theme') { input.value = ''; toggleTheme(); return ''; }
  if (rawPrompt === '/new') { input.value = ''; await createNewThread(); return ''; }
  if (rawPrompt === '/schedule') { input.value = ''; openTab('workflows'); return ''; }
  if (rawPrompt === '/ui tui') { input.value = ''; switchUiMode('tui'); return ''; }
  if (rawPrompt === '/ui chat') { input.value = ''; switchUiMode('chat'); return ''; }
  if (rawPrompt === '/voice' || rawPrompt === '/voice live') { input.value = ''; await voice.toggleLive(); return ''; }
  if (rawPrompt === '/voice dictate' || rawPrompt === '/record') { input.value = ''; await voice.toggleDictate(); return ''; }
  if (rawPrompt === '/cloud') {
    input.value = '';
    toast('Run in shell: grok cloud send -m "<task>" (requires git origin remote)', 'ok');
    return '';
  }

  if (voice.dictating) {
    await voice.stopDictate();
  }

  if (!state.activeThreadId) {
    await createNewThread();
  }
  if (!rawPrompt && !(state.activeThread?.comments || []).some((c) => c.pending)) return '';
  if (state.isStreaming) return '';

  if (overridePrompt === null) input.value = '';
  hideAutocomplete();

  state.isStreaming = true;
  state.streamDraft = { thinking: '', text: '', toolCalls: [] };
  $('btn-send').classList.add('hidden');
  $('btn-stop').classList.remove('hidden');

  // Optimistically show user message
  if (state.activeThread) {
    state.activeThread.messages.push({ id: 'tmp-u', role: 'user', content: rawPrompt || '(See attached inline review comments)' });
  }
  renderMessages();

  let finalAssistantText = '';
  try {
    const res = await fetch(`/api/threads/${encodeURIComponent(state.activeThreadId)}/send`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: rawPrompt,
        model: $('sel-model').value,
        effort: $('sel-effort').value,
        mode: $('sel-mode').value,
        permission: $('sel-permission').value,
        backend: $('sel-backend').value,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `HTTP ${res.status}`;
      try { errMsg = JSON.parse(errText)?.error || errMsg; } catch { if (errText) errMsg = errText.slice(0, 180); }
      if (state.activeThread) {
        state.activeThread.messages.push({ id: `err-${Date.now()}`, role: 'assistant', isError: true, content: `Request failed: **${errMsg}**` });
      }
      throw new Error(errMsg);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() || '';
      for (const blk of blocks) {
        const em = blk.match(/^event:\s*(\S+)\ndata:\s*([\s\S]+)$/);
        if (!em) continue;
        const [, evName, jsonStr] = em;
        const data = JSON.parse(jsonStr);
        if (evName === 'event') {
          if (data.type === 'delta') state.streamDraft.text += data.text || '';
          else if (data.type === 'assistant') state.streamDraft.text += data.text || '';
          else if (data.type === 'thinking') state.streamDraft.thinking += (state.streamDraft.thinking ? '\n' : '') + (data.text || '');
          else if (data.type === 'tool_call') state.streamDraft.toolCalls.push(data);
          renderMessages();
        } else if (evName === 'done') {
          state.activeThread = data.thread;
          finalAssistantText = data.message?.content || '';
          if (data.thread.artifacts?.length && rawPrompt.toLowerCase().startsWith('/plan')) {
            const latestArt = data.thread.artifacts[data.thread.artifacts.length - 1];
            state.artifactView.activeId = latestArt.id;
            openTab('artifacts');
          }
          if (voice.liveActive && finalAssistantText) {
            voice.speakIfLive(finalAssistantText);
          }
        } else if (evName === 'error') {
          toast(data.error || 'Run failed', 'err');
        }
      }
    }
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    state.isStreaming = false;
    $('btn-send').classList.remove('hidden');
    $('btn-stop').classList.add('hidden');
    const threadsRes = await api('/api/threads').catch(() => ({ threads: state.threads }));
    state.threads = threadsRes.threads;
    renderThreadsList();
    if (state.activeThreadId) await selectThread(state.activeThreadId, false).catch(() => renderMessages());
    else renderMessages();
  }
  return finalAssistantText;
}

async function createNewThread() {
  const t = await api('/api/threads', {
    method: 'POST',
    body: JSON.stringify({
      workspace: state.status?.activeWorkspace,
      model: $('sel-model').value || 'auto',
      mode: $('sel-mode').value || 'agent',
      effort: $('sel-effort').value || 'high',
      permission: $('sel-permission').value || 'auto-review',
      backend: $('sel-backend').value || 'auto',
    }),
  });
  const listRes = await api('/api/threads');
  state.threads = listRes.threads;
  await selectThread(t.id);
}

// ---------- Split Pane ----------
function renderSplitPane() {
  const sel = $('split-thread-select');
  sel.innerHTML = state.threads.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)}</option>`).join('');
  if (!state.splitThreadId && state.threads.length > 0) state.splitThreadId = state.threads[0].id;
  sel.value = state.splitThreadId || '';
  if (!state.splitThreadId) return;
  api(`/api/threads/${encodeURIComponent(state.splitThreadId)}`).then((t) => {
    $('split-messages').innerHTML = `<div class="messages-container">${(t.messages || []).map((m) => renderSingleMessage(m, t.artifacts)).join('')}</div>`;
  }).catch(() => {});
}

// ---------- Tabbed Side Panel ----------
const TAB_TITLES = {
  review: 'Review',
  files: 'Files',
  terminal: 'Terminal',
  artifacts: 'Artifacts',
  workflows: 'Workflows',
  plugins: 'Plugins & MCP',
  hub: 'Hub Manager',
  grpc: 'gRPC & Auth',
  compare: 'vs. AGY Hub',
  newtab: 'New Tab',
};

function openTab(type, opts = {}) {
  let existing = state.tabs.find((t) => t.type === type && type !== 'terminal');
  if (existing) {
    state.activeTabId = existing.id;
  } else {
    let title = opts.title || TAB_TITLES[type] || type;
    if (type === 'terminal' && !opts.title) {
      const count = state.tabs.filter((t) => t.type === 'terminal').length + 1;
      title = `Terminal ${count}`;
    }
    const tab = { id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, type, title };
    state.tabs.push(tab);
    state.activeTabId = tab.id;
  }
  if (opts.artifactId) state.artifactView.activeId = opts.artifactId;
  // Auto-collapse Overview panel on narrower viewports (matching agy --hub behavior)
  if (window.innerWidth < 1560 || state.splitOpen) {
    $('overview-panel').classList.add('collapsed');
    $('btn-toggle-overview').classList.remove('active');
  }
  $('side-panel').classList.remove('hidden');
  $('sidepanel-resizer').classList.remove('hidden');
  $('btn-toggle-sidepanel').classList.add('active');
  renderTabBar();
  renderActiveTab();
}

function closeTab(tabId) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const [removed] = state.tabs.splice(idx, 1);
  state.closedTabs.push(removed);
  if (state.tabs.length === 0) {
    state.activeTabId = null;
    $('side-panel').classList.add('hidden');
    $('side-panel').classList.remove('maximized');
    $('maximized-mini-composer').classList.add('hidden');
    $('sidepanel-resizer').classList.add('hidden');
    $('btn-toggle-sidepanel').classList.remove('active');
    return;
  }
  if (state.activeTabId === tabId) {
    state.activeTabId = state.tabs[Math.max(0, idx - 1)].id;
  }
  renderTabBar();
  renderActiveTab();
}

function renderTabBar() {
  $('tabbar-tabs').innerHTML = state.tabs
    .map(
      (t) => `<div class="tab-item ${t.id === state.activeTabId ? 'active' : ''}" data-tab-id="${t.id}" title="${escapeHtml(t.title)}">
        <span>${escapeHtml(t.title)}</span>
        <span class="tab-close" data-close-tab="${t.id}">×</span>
      </div>`
    )
    .join('');
}

async function renderActiveTab() {
  const tab = state.tabs.find((t) => t.id === state.activeTabId);
  const body = $('side-panel-content');
  if (!tab) { body.innerHTML = ''; return; }

  // Clear previous tab content immediately so failed API calls never show stale DOM
  body.innerHTML = `<div class="panel-pad"><div class="muted" style="font-size:12px;">Loading ${escapeHtml(tab.title)}…</div></div>`;

  try {
    if (tab.type === 'newtab') return await renderNewTabPage(body);
    if (tab.type === 'review') return await renderReviewTab(body);
    if (tab.type === 'files') return await renderFilesTab(body);
    if (tab.type === 'terminal') return await renderTerminalTab(body);
    if (tab.type === 'artifacts') return await renderArtifactsTab(body);
    if (tab.type === 'workflows') return await renderWorkflowsTab(body);
    if (tab.type === 'plugins') return await renderPluginsTab(body);
    if (tab.type === 'hub') return await renderHubTab(body);
    if (tab.type === 'grpc') return await renderGrpcAuthTab(body);
    if (tab.type === 'compare') return await renderCompareTab(body);
  } catch (err) {
    body.innerHTML = `<div class="panel-pad"><div class="panel-error-card"><strong>Could not load ${escapeHtml(tab.title)}</strong><div style="margin-top:6px;">${escapeHtml(err.message)}</div><button id="btn-retry-tab" class="btn-secondary btn-xs" style="margin-top:10px;">Retry</button></div></div>`;
    const retry = $('btn-retry-tab');
    if (retry) retry.onclick = () => renderActiveTab();
  }
}

function renderNewTabPage(body) {
  body.innerHTML = `<div class="panel-pad">
    <h3 style="margin:0;">Open a side-panel view</h3>
    <div class="starter-grid">
      ${['review', 'files', 'terminal', 'artifacts', 'workflows', 'plugins', 'hub', 'grpc', 'compare']
        .map((k) => `<button class="starter-btn" data-open-tab="${k}"><strong>${TAB_TITLES[k]}</strong><span>Launch ${k} inspector</span></button>`)
        .join('')}
    </div>
  </div>`;
}

// ---------- Review Tab ----------
async function renderReviewTab(body) {
  const ws = encodeURIComponent(state.status?.activeWorkspace || '');
  const r = state.reviewState;
  const data = await api(`/api/git/diff?workspace=${ws}&mode=${r.mode}&ignoreWhitespace=${r.ignoreWhitespace ? '1' : '0'}`);
  r.data = data;

  const filesHtml = (data.files || []).length
    ? data.files
        .map(
          (f) => `<div class="review-file-row ${r.activeFile === f.path ? 'active' : ''}" data-rev-file="${escapeHtml(f.path)}">
            <span class="git-status-badge ${escapeHtml(f.status)}">${escapeHtml(f.status)}</span>
            <span class="review-file-name" title="${escapeHtml(f.path)}">${escapeHtml(f.path.split('/').pop())}</span>
            <div class="review-file-actions">
              ${f.staged ? `<button class="icon-btn-sm" data-git-unstage="${escapeHtml(f.path)}" title="Unstage">−</button>` : `<button class="icon-btn-sm" data-git-stage="${escapeHtml(f.path)}" title="Stage">+</button>`}
              <button class="icon-btn-sm" data-git-discard="${escapeHtml(f.path)}" title="Discard">↺</button>
            </div>
          </div>`
        )
        .join('')
    : '<div class="muted" style="padding:8px;font-size:11.5px;">Working tree clean</div>';

  const diffsHtml = (data.diffs || []).length
    ? data.diffs.map((d) => renderDiffFileHtml(d, { viewMode: r.viewMode, query: r.query })).join('')
    : `<div class="muted" style="padding:18px;">${data.isRepo ? 'No changes to display for this comparison.' : 'Active workspace is not a Git repository.'}</div>`;

  body.innerHTML = `<div class="panel-toolbar">
      <select id="rev-mode" class="mini-select">
        <option value="uncommitted" ${r.mode === 'uncommitted' ? 'selected' : ''}>Uncommitted</option>
        <option value="branch" ${r.mode === 'branch' ? 'selected' : ''}>Branch vs Base</option>
      </select>
      <button id="rev-view-toggle" class="btn-secondary btn-xs">${r.viewMode === 'split' ? 'Split' : 'Stacked'}</button>
      <button id="rev-ws-toggle" class="btn-secondary btn-xs">${r.ignoreWhitespace ? 'Show WS' : 'Hide WS'}</button>
      <input id="rev-search" class="mini-select" style="flex:1;min-width:90px;font-family:inherit;" placeholder="Search diffs…" value="${escapeHtml(r.query)}" />
      <button id="rev-refresh" class="btn-secondary btn-xs">Refresh</button>
      <button id="rev-open-commit" class="btn-primary btn-xs">Commit</button>
      ${data.ahead > 0 ? `<button id="rev-push" class="btn-secondary btn-xs">Push (${data.ahead})</button>` : ''}
    </div>
    <div class="review-layout">
      <div class="review-files">${filesHtml}</div>
      <div class="diff-scroll" id="diff-scroll-area">${diffsHtml}</div>
    </div>`;

  $('rev-mode').onchange = (e) => { r.mode = e.target.value; renderReviewTab(body); };
  $('rev-view-toggle').onclick = () => { r.viewMode = r.viewMode === 'split' ? 'stacked' : 'split'; renderReviewTab(body); };
  $('rev-ws-toggle').onclick = () => { r.ignoreWhitespace = !r.ignoreWhitespace; renderReviewTab(body); };
  $('rev-refresh').onclick = () => renderReviewTab(body);
  $('rev-search').oninput = (e) => { r.query = e.target.value; renderReviewTab(body); };
  $('rev-open-commit').onclick = () => {
    $('commit-modal-title').textContent = `Commit changes (${data.branch || 'HEAD'})`;
    $('commit-modal-meta').textContent = `${data.files?.length || 0} changed file(s) · +${data.totals?.added || 0} -${data.totals?.deleted || 0}`;
    $('commit-modal-error').classList.add('hidden');
    $('commit-modal').classList.remove('hidden');
  };
  const pushBtn = $('rev-push');
  if (pushBtn) {
    pushBtn.onclick = async () => {
      try {
        const res = await api('/api/git/push', { method: 'POST', body: JSON.stringify({ workspace: state.status?.activeWorkspace }) });
        toast(res.output || 'Pushed', 'ok');
        refreshAll();
      } catch (err) { toast(err.message, 'err'); }
    };
  }
}

// ---------- Files Tab ----------
async function renderFilesTab(body) {
  const ws = encodeURIComponent(state.status?.activeWorkspace || '');
  const treeRes = await api(`/api/files/tree?workspace=${ws}`);
  state.filesState.tree = treeRes.tree || [];

  const renderNodes = (nodes, depth = 0) =>
    nodes
      .map((n) => {
        const pad = depth * 12 + 6;
        if (n.type === 'dir') {
          return `<div class="tree-row" style="padding-left:${pad}px;font-weight:500;">▸ ${escapeHtml(n.name)}</div>${renderNodes(n.children || [], depth + 1)}`;
        }
        return `<div class="tree-row ${state.filesState.activePath === n.path ? 'active' : ''}" style="padding-left:${pad}px;" data-open-file="${escapeHtml(n.path)}">· ${escapeHtml(n.name)}</div>`;
      })
      .join('');

  const codeHtml = state.filesState.activePath
    ? state.filesState.content
        .split('\n')
        .map((ln, idx) => `<div class="code-line"><span class="code-ln">${idx + 1}</span><span class="code-tx">${escapeHtml(ln)}</span></div>`)
        .join('')
    : '<div class="muted" style="padding:18px;">Select a file on the left to inspect its source.</div>';

  body.innerHTML = `<div class="panel-toolbar">
      <span class="muted" style="font-family:var(--font-mono);font-size:11px;flex:1;">${escapeHtml(state.filesState.activePath || 'Workspace Files')}</span>
      ${state.filesState.activePath ? `<button id="btn-quote-file" class="btn-secondary btn-xs">Quote to Chat</button>` : ''}
      <button id="btn-refresh-files" class="btn-secondary btn-xs">Refresh</button>
    </div>
    <div class="files-layout">
      <div class="files-tree">${renderNodes(state.filesState.tree)}</div>
      <div class="file-viewer">${codeHtml}</div>
    </div>`;

  $('btn-refresh-files').onclick = () => renderFilesTab(body);
  const qBtn = $('btn-quote-file');
  if (qBtn) {
    qBtn.onclick = () => {
      const inp = $('composer-input');
      inp.value += `${inp.value ? ' ' : ''}@${state.filesState.activePath} `;
      inp.focus();
      toast(`Added @${state.filesState.activePath} to composer`, 'ok');
    };
  }
}

// ---------- Terminal Tab ----------
async function renderTerminalTab(body) {
  let listRes = await api('/api/terminals');
  if (!listRes.terminals.length) {
    const created = await api('/api/terminals', { method: 'POST', body: JSON.stringify({ cwd: state.status?.activeWorkspace }) });
    listRes = { terminals: [created] };
  }
  state.termState.sessions = listRes.terminals;
  if (!state.termState.activeTermId || !listRes.terminals.some((x) => x.id === state.termState.activeTermId)) {
    state.termState.activeTermId = listRes.terminals[0].id;
  }
  const active = listRes.terminals.find((x) => x.id === state.termState.activeTermId);
  const outHtml = state.termState.outputs[active.id] || `<span class="muted">Connected to ${escapeHtml(active.cwd)}. Type any shell command and press Enter.</span>\n`;

  body.innerHTML = `<div class="panel-toolbar">
      <select id="term-select" class="mini-select">${listRes.terminals.map((t) => `<option value="${t.id}" ${t.id === active.id ? 'selected' : ''}>${escapeHtml(t.title)}</option>`).join('')}</select>
      <button id="term-new" class="btn-secondary btn-xs">+ Shell</button>
      <button id="term-clear" class="btn-secondary btn-xs">Clear</button>
      <button id="term-kill" class="btn-danger btn-xs">Stop</button>
    </div>
    <div class="term-wrap">
      <div id="term-output" class="term-output">${outHtml}</div>
      <div class="term-input-row">
        <span class="term-prompt">${escapeHtml(active.cwd.split('/').pop() || '/')} $</span>
        <input id="term-input" class="term-input" placeholder="e.g. git status, ls -la, npm test" autocomplete="off" />
      </div>
    </div>`;

  $('term-select').onchange = (e) => { state.termState.activeTermId = e.target.value; renderTerminalTab(body); };
  $('term-new').onclick = async () => {
    const t = await api('/api/terminals', { method: 'POST', body: JSON.stringify({ cwd: state.status?.activeWorkspace }) });
    state.termState.activeTermId = t.id;
    renderTerminalTab(body);
  };
  $('term-clear').onclick = () => { state.termState.outputs[active.id] = ''; renderTerminalTab(body); };
  $('term-kill').onclick = async () => {
    await api(`/api/terminals/${active.id}/kill`, { method: 'POST' });
    toast('Sent SIGTERM to active command');
  };
  const inp = $('term-input');
  inp.focus();
  inp.onkeydown = async (e) => {
    if (e.key !== 'Enter') return;
    const cmd = inp.value;
    inp.value = '';
    if (!cmd.trim()) return;
    const outEl = $('term-output');
    state.termState.outputs[active.id] = (state.termState.outputs[active.id] || '') + `<span class="term-cmd-echo">$ ${escapeHtml(cmd)}</span>\n`;
    outEl.innerHTML = state.termState.outputs[active.id];
    outEl.scrollTop = outEl.scrollHeight;

    const res = await fetch(`/api/terminals/${active.id}/exec`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: cmd }),
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() || '';
      for (const blk of blocks) {
        const em = blk.match(/^event:\s*(\S+)\ndata:\s*([\s\S]+)$/);
        if (!em) continue;
        const data = JSON.parse(em[2]);
        if (em[1] === 'data') {
          const piece = data.stream === 'stderr' ? `<span class="term-stderr">${escapeHtml(data.text)}</span>` : escapeHtml(data.text);
          state.termState.outputs[active.id] += piece;
          outEl.innerHTML = state.termState.outputs[active.id];
          outEl.scrollTop = outEl.scrollHeight;
        }
      }
    }
  };
}

// ---------- Artifacts Tab ----------
function renderArtifactsTab(body) {
  const arts = state.activeThread?.artifacts || [];
  if (arts.length === 0) {
    body.innerHTML = `<div class="panel-pad"><div class="card"><h3>No Artifacts Yet</h3><p class="muted" style="margin:0;">Type <code>/plan build feature X</code> in the chat composer to generate an interactive Markdown Implementation Plan with SVG Mermaid diagrams.</p></div></div>`;
    return;
  }
  const active = arts.find((a) => a.id === state.artifactView.activeId) || arts[arts.length - 1];
  state.artifactView.activeId = active.id;

  body.innerHTML = `<div class="panel-toolbar">
      <select id="art-select" class="mini-select">${arts.map((a) => `<option value="${a.id}" ${a.id === active.id ? 'selected' : ''}>${escapeHtml(a.title)}</option>`).join('')}</select>
      <button id="art-mode-toggle" class="btn-secondary btn-xs">${state.artifactView.mode === 'preview' ? 'Code' : 'Preview'}</button>
      <button id="art-refresh" class="btn-secondary btn-xs">Refresh</button>
      <button id="art-print" class="btn-secondary btn-xs">PDF</button>
      <button id="art-reject" class="btn-danger btn-xs">Reject</button>
      <button id="art-approve" class="btn-primary btn-xs">Approve</button>
    </div>
    <div class="panel-pad">
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="tag ${active.status === 'approved' ? 'ok' : active.status === 'rejected' ? 'err' : 'accent'}">${escapeHtml(active.status || 'draft')}</span>
        <span class="muted" style="font-family:var(--font-mono);font-size:11px;">${escapeHtml(active.filename || '')}</span>
      </div>
      <div class="card msg-body">${state.artifactView.mode === 'preview' ? renderMarkdown(active.content) : `<pre class="code-block-sm">${escapeHtml(active.content)}</pre>`}</div>
    </div>`;

  $('art-select').onchange = (e) => { state.artifactView.activeId = e.target.value; renderArtifactsTab(body); };
  $('art-mode-toggle').onclick = () => { state.artifactView.mode = state.artifactView.mode === 'preview' ? 'code' : 'preview'; renderArtifactsTab(body); };
  $('art-print').onclick = () => window.print();
  const act = async (action) => {
    await api(`/api/threads/${state.activeThreadId}/artifacts/${active.id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
    await selectThread(state.activeThreadId, false);
    renderArtifactsTab(body);
    toast(`Artifact ${action}d`, 'ok');
  };
  $('art-approve').onclick = () => act('approve');
  $('art-reject').onclick = () => act('reject');
  $('art-refresh').onclick = () => act('refresh');
}

// ---------- Workflows & Schedules Tab ----------
async function renderWorkflowsTab(body) {
  const ws = encodeURIComponent(state.status?.activeWorkspace || '');
  const [cust, sch] = await Promise.all([api(`/api/customizations?workspace=${ws}`), api('/api/hub/schedules')]);
  const subs = state.activeThread?.subagents || [];

  body.innerHTML = `<div class="panel-pad">
    <div class="card">
      <h3>Dynamic Workflows (.grok/workflows/)</h3>
      ${cust.workflows.length ? cust.workflows.map((w) => `<div class="ov-list-item"><span><code>${escapeHtml(w.command)}</code></span><span class="muted">${escapeHtml(w.scope)}</span></div>`).join('') : '<div class="muted" style="font-size:12px;">No JS workflows found. Add <code>.grok/workflows/survey.js</code> or run <code>/workflow</code> in chat.</div>'}
    </div>
    <div class="card">
      <h3>Subagents in Thread</h3>
      ${subs.length ? subs.map((sa) => `<div class="ov-list-item"><span><strong>${escapeHtml(sa.name)}</strong> — ${escapeHtml(sa.summary || '')}</span><span class="tag ok">${escapeHtml(sa.status)}</span></div>`).join('') : '<div class="muted" style="font-size:12px;">No subagents started in this conversation yet.</div>'}
    </div>
    <div class="card">
      <h3>Scheduled Prompts <span class="tag accent">${(sch.schedules || []).length}</span></h3>
      <div class="muted" style="font-size:11px;margin-bottom:8px;">Runs prompts automatically on a schedule against your active backend (<code>cli</code> / <code>grpc</code> / <code>sim</code>). Accessible in Chat UI, Web TUI (<code>/schedule</code>), and CLI (<code>cursor-hub schedule</code>).</div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <input id="sch-name" class="text-input" style="flex:1;min-width:140px;" placeholder="Schedule name (e.g. Daily git audit)" />
          <select id="sch-kind" class="mini-select" style="height:30px;">
            <option value="interval">Every interval</option>
            <option value="cron">Cron (5-field)</option>
            <option value="once">One-off</option>
          </select>
          <input id="sch-spec" class="text-input" style="max-width:150px;font-family:var(--font-mono);" value="30m" placeholder="30m / 0 9 * * 1-5" />
        </div>
        <textarea id="sch-prompt" class="text-input" rows="2" placeholder="Prompt to run automatically… (e.g. Summarize git status and flag any risky changes)"></textarea>
        <div style="display:flex;justify-content:flex-end;">
          <button id="sch-add" class="btn-primary btn-xs">Create Scheduled Prompt</button>
        </div>
      </div>
      <div id="sch-list">
        ${(sch.schedules || []).map((s) => {
          const spec = s.kind === 'interval' ? `every ${s.interval}` : s.kind === 'once' ? `once ${String(s.runAt || '').slice(0, 16)}` : s.cron;
          const nextLabel = s.nextRunAt ? new Date(s.nextRunAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
          const statusCls = s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'error' ? 'err' : s.lastStatus === 'running' ? 'accent' : 'warn';
          return `<div class="ov-list-item" style="flex-direction:column;align-items:stretch;gap:5px;padding:8px 0;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span><strong>${escapeHtml(s.name)}</strong> <code style="font-size:10px;">${escapeHtml(spec || '')}</code> <span class="tag ${s.enabled === false ? 'warn' : statusCls}">${s.enabled === false ? 'PAUSED' : escapeHtml((s.lastStatus || 'ACTIVE').toUpperCase())}</span></span>
              <span style="display:flex;gap:4px;flex-shrink:0;">
                <button class="btn-secondary btn-xs" data-run-sch="${escapeHtml(s.id)}">Run Now</button>
                <button class="btn-secondary btn-xs" data-toggle-sch="${escapeHtml(s.id)}" data-enabled="${s.enabled !== false}">${s.enabled === false ? 'Resume' : 'Pause'}</button>
                ${s.lastThreadId ? `<button class="btn-secondary btn-xs" data-open-sch-thread="${escapeHtml(s.lastThreadId)}">Open</button>` : ''}
                <button class="icon-btn-sm" data-del-sch="${escapeHtml(s.id)}" title="Delete schedule">×</button>
              </span>
            </div>
            <div class="muted" style="font-size:11px;">${escapeHtml((s.prompt || '').slice(0, 120))} · Runs: ${s.runCount || 0} · Next: ${escapeHtml(nextLabel)}${s.lastError ? ` · Error: ${escapeHtml(s.lastError.slice(0, 80))}` : ''}</div>
          </div>`;
        }).join('') || '<div class="muted" style="font-size:12px;">No scheduled prompts yet.</div>'}
      </div>
    </div>
  </div>`;

  const kindSel = $('sch-kind');
  const specInp = $('sch-spec');
  kindSel.onchange = () => {
    if (kindSel.value === 'interval') specInp.value = '30m';
    else if (kindSel.value === 'cron') specInp.value = '0 9 * * 1-5';
    else specInp.value = new Date(Date.now() + 3600_000).toISOString().slice(0, 16);
  };

  $('sch-add').onclick = async () => {
    const name = $('sch-name').value.trim();
    const kind = kindSel.value;
    const spec = specInp.value.trim();
    const prompt = $('sch-prompt').value.trim() || name;
    if (!name || !prompt) { toast('Enter a schedule name and prompt.', 'err'); return; }
    const payload = { name, prompt, kind };
    if (kind === 'interval') payload.interval = spec;
    else if (kind === 'cron') payload.cron = spec;
    else payload.runAt = spec;
    try {
      await api('/api/hub/schedules', { method: 'POST', body: JSON.stringify(payload) });
      toast(`Scheduled prompt "${name}" created`, 'ok');
      renderWorkflowsTab(body);
    } catch (err) { toast(err.message, 'err'); }
  };

  body.querySelectorAll('[data-run-sch]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.runSch;
      b.disabled = true;
      b.textContent = 'Running…';
      try {
        const res = await api(`/api/hub/schedules/${encodeURIComponent(id)}/run`, { method: 'POST' });
        toast('Scheduled prompt executed', 'ok');
        const tr = await api('/api/threads').catch(() => ({ threads: state.threads }));
        state.threads = tr.threads;
        renderThreadsList();
        if (res.threadId) await selectThread(res.threadId);
        renderWorkflowsTab(body);
      } catch (err) {
        toast(err.message, 'err');
        renderWorkflowsTab(body);
      }
    };
  });
  body.querySelectorAll('[data-toggle-sch]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.toggleSch;
      const enabled = b.dataset.enabled !== 'true';
      await api(`/api/hub/schedules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
      renderWorkflowsTab(body);
    };
  });
  body.querySelectorAll('[data-open-sch-thread]').forEach((b) => {
    b.onclick = () => selectThread(b.dataset.openSchThread);
  });
  body.querySelectorAll('[data-del-sch]').forEach((b) => {
    b.onclick = async () => {
      await api(`/api/hub/schedules/${encodeURIComponent(b.dataset.delSch)}`, { method: 'DELETE' });
      renderWorkflowsTab(body);
    };
  });
}

// ---------- Plugins & MCP Tab ----------
async function renderPluginsTab(body) {
  const ws = encodeURIComponent(state.status?.activeWorkspace || '');
  const cust = await api(`/api/customizations?workspace=${ws}`);
  body.innerHTML = `<div class="panel-pad">
    <div class="card"><h3>Rules (${cust.rules.length})</h3>${cust.rules.map((r) => `<div class="ov-list-item"><span>${escapeHtml(r.name)}</span><span class="tag accent">${escapeHtml(r.scope)}</span></div>`).join('') || '<div class="muted">No .cursorrules, .cursor/rules, or AGENTS.md found.</div>'}</div>
    <div class="card"><h3>Skills (${cust.skills.length})</h3>${cust.skills.map((s) => `<div class="ov-list-item"><span>${escapeHtml(s.name)}</span><span class="tag ok">${escapeHtml(s.scope)}</span></div>`).join('') || '<div class="muted">No skills found under .agents/skills or .cursor/skills.</div>'}</div>
    <div class="card"><h3>MCP Servers (${cust.mcpServers.length})</h3>${cust.mcpServers.map((m) => `<div class="ov-list-item"><span><strong>${escapeHtml(m.name)}</strong> <span class="muted">${escapeHtml(m.transport)}</span></span><span class="tag accent">${escapeHtml(m.scope)}</span></div>`).join('') || '<div class="muted">No mcp.json servers configured.</div>'}</div>
  </div>`;
}

// ---------- Hub Manager Tab (pengzuhao/agy-hub parity) ----------
async function renderHubTab(body) {
  const [status, logsRes] = await Promise.all([api('/api/status'), api('/api/hub/logs?lines=100')]);
  state.status = status;

  body.innerHTML = `<div class="panel-pad">
    <div class="card">
      <h3>Daemon Health <span class="tag ok">PID ${status.pid}</span></h3>
      <div class="kv-grid">
        <span class="kv-key">Endpoint</span><span class="kv-val">http://127.0.0.1:${status.port}</span>
        <span class="kv-key">Uptime</span><span class="kv-val">${status.uptimeSec}s</span>
        <span class="kv-key">Runtime</span><span class="kv-val">${status.platform}/${status.arch} · Node ${status.nodeVersion}</span>
        <span class="kv-key">CLI Binaries</span><span class="kv-val">${status.cliBinaries.length ? status.cliBinaries.map((c) => `${c.name} (${c.version})`).join(', ') : 'None found'}</span>
        <span class="kv-key">SDK Bridge</span><span class="kv-val">${status.sdkBridge.available ? status.sdkBridge.path : 'Not installed'}</span>
        <span class="kv-key">SSH Forward</span><span class="kv-val">${escapeHtml(status.sshForwardCommand)}</span>
      </div>
      <div style="display:flex;gap:6px;margin-top:10px;">
        <button id="hub-copy-ssh" class="btn-secondary btn-xs">Copy ssh -L</button>
        <button id="hub-cleanup-stray" class="btn-danger btn-xs">Cleanup Stray (${status.strayCount})</button>
        <button id="hub-refresh" class="btn-secondary btn-xs">Refresh</button>
      </div>
    </div>

    <div class="card">
      <h3>Managed Workspaces (--add-dir)</h3>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <input id="hub-dir-input" class="text-input" placeholder="/path/to/workspace" />
        <button id="hub-dir-add" class="btn-primary btn-xs">Add</button>
      </div>
      ${status.workspaces.map((d) => `<div class="ov-list-item"><span style="font-family:var(--font-mono);font-size:11px;">${d === status.activeWorkspace ? '● ' : ''}${escapeHtml(d)}</span><span style="display:flex;gap:4px;"><button class="btn-secondary btn-xs" data-activate-dir="${escapeHtml(d)}">Use</button><button class="icon-btn-sm" data-remove-dir="${escapeHtml(d)}">×</button></span></div>`).join('')}
      ${status.discoveredWorkspaces.length ? `<div class="ov-section-title" style="margin-top:8px;">Discovered</div>${status.discoveredWorkspaces.map((d) => `<div class="ov-list-item"><span style="font-family:var(--font-mono);font-size:11px;">${escapeHtml(d.name)} <span class="muted">(${d.source})</span></span><span style="display:flex;gap:4px;"><button class="btn-secondary btn-xs" data-adopt-dir="${escapeHtml(d.path)}">Adopt</button><button class="icon-btn-sm" data-ignore-dir="${escapeHtml(d.path)}">×</button></span></div>`).join('')}` : ''}
    </div>

    <div class="card">
      <h3>Process Audit (${status.processes.length})</h3>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>PID</th><th>Kind</th><th>Elapsed</th><th>Command</th></tr></thead>
      <tbody>${status.processes.map((p) => `<tr><td>${p.pid}</td><td><span class="tag ${p.isStray ? 'err' : p.isManaged ? 'ok' : 'accent'}">${escapeHtml(p.kind)}</span></td><td>${escapeHtml(p.elapsed)}</td><td style="font-family:var(--font-mono);font-size:10.5px;">${escapeHtml(p.command)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No matching processes</td></tr>'}</tbody></table></div>
    </div>

    <div class="card">
      <h3>Redacted Daemon Logs <button id="hub-clear-logs" class="btn-secondary btn-xs">Clear</button></h3>
      <div class="log-box">${escapeHtml((logsRes.lines || []).join('\n') || '(empty)')}</div>
    </div>
  </div>`;

  $('hub-copy-ssh').onclick = () => { navigator.clipboard?.writeText(status.sshForwardCommand); toast('Copied ssh -L command', 'ok'); };
  $('hub-refresh').onclick = () => renderHubTab(body);
  $('hub-cleanup-stray').onclick = async () => {
    const res = await api('/api/hub/cleanup-stray', { method: 'POST' });
    toast(`Cleaned ${res.killed.length} stray process(es)`, 'ok');
    renderHubTab(body);
  };
  $('hub-dir-add').onclick = async () => {
    const p = $('hub-dir-input').value.trim();
    if (!p) return;
    await api('/api/hub/dirs', { method: 'POST', body: JSON.stringify({ path: p, action: 'activate' }) });
    await refreshAll();
    renderHubTab(body);
  };
  $('hub-clear-logs').onclick = async () => {
    await api('/api/hub/logs', { method: 'DELETE' });
    renderHubTab(body);
  };
}

// ---------- gRPC & Auth Inspector Tab ----------
async function renderGrpcAuthTab(body) {
  const [auth, usage, hdrs, voiceStatus] = await Promise.all([
    api('/api/auth/status'),
    api('/api/usage'),
    api('/api/rpc/headers'),
    api('/api/voice/status').catch(() => null),
  ]);
  const u = usage.normalized;

  body.innerHTML = `<div class="panel-pad">
    <div class="card">
      <h3>Cursor Plan Usage ${usage.simulated ? '<span class="tag warn">SIMULATED</span>' : '<span class="tag ok">LIVE gRPC</span>'}</h3>
      <div class="muted" style="font-size:11px;margin-bottom:10px;">${escapeHtml(u.planName)}${u.resetsInLabel ? ` · Resets in ${escapeHtml(u.resetsInLabel)}` : ''}${usage.fallbackReason ? ` · Fallback: ${escapeHtml(usage.fallbackReason)}` : ''}</div>
      ${(u.pools || []).map((p) => `<div class="meter-row">
        <div class="meter-head"><span>${escapeHtml(p.label)}</span><strong>${p.percentUsed}% used · ${p.percentLeft}% left</strong></div>
        <div class="meter-track"><div class="meter-fill ${p.percentUsed > 85 ? 'err' : p.percentUsed > 65 ? 'warn' : 'ok'}" style="width:${Math.min(100, p.percentUsed)}%"></div></div>
      </div>`).join('')}
      ${u.onDemand?.limitDollars != null ? `<div class="meter-row"><div class="meter-head"><span>On-Demand Spend</span><strong>$${(u.onDemand.usedDollars || 0).toFixed(2)} / $${u.onDemand.limitDollars.toFixed(2)}</strong></div><div class="meter-track"><div class="meter-fill" style="width:${Math.min(100, ((u.onDemand.usedDollars || 0) / Math.max(1, u.onDemand.limitDollars)) * 100)}%"></div></div></div>` : ''}
    </div>

    <div class="card">
      <h3>Cursor Voice gRPC API ${voiceStatus?.live ? '<span class="tag ok">LIVE gRPC</span>' : '<span class="tag warn">FALLBACK</span>'}</h3>
      <div class="muted" style="font-size:11px;margin-bottom:8px;">Voice ID: <strong>${escapeHtml(voiceStatus?.voiceId || 'ara')}</strong> · State: <code>${escapeHtml(voiceStatus?.voiceChat || 'UNKNOWN')}</code>${voiceStatus?.reason ? ` · ${escapeHtml(voiceStatus.reason)}` : ''}</div>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>RPC / Relay</th><th>Mode</th><th>Notes</th></tr></thead>
      <tbody>
        <tr><td><code>AiService/StreamStt</code></td><td>HTTP/2 BiDi</td><td>Primary dictation (16 kHz PCM16, Connect-JSON)</td></tr>
        <tr><td><code>AiService/GetRealtimeVoice</code></td><td>Unary JSON</td><td>Live voice status &amp; default voice ID</td></tr>
        <tr><td><code>AiService/MintRealtimeVoiceSecret</code></td><td>Unary + WS</td><td>Server-side relay to <code>grok-voice-3.0</code> (24 kHz)</td></tr>
        <tr><td><code>AiService/TranscribeAudio</code></td><td>Unary Proto</td><td>Optional (may return 401 Upgrade to Pro)</td></tr>
        <tr><td><code>AiService/TextToSpeech</code></td><td>Unary Proto</td><td>Optional (may return 401 Upgrade to Pro)</td></tr>
      </tbody></table></div>
    </div>

    <div class="card">
      <h3>Auth &amp; macOS Keychain <span class="tag ${auth.authenticated ? 'ok' : 'warn'}">${auth.authenticated ? 'SIGNED IN' : 'UNAUTH'}</span></h3>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Source</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>${auth.sources.map((s) => `<tr><td>${escapeHtml(s.label)}</td><td><span class="tag ${s.available ? 'ok' : 'warn'}">${s.available ? 'OK' : 'N/A'}</span></td><td style="font-size:11px;">${escapeHtml(s.masked || s.reason || '')}</td></tr>`).join('')}</tbody></table></div>
      <div class="code-block-sm" style="margin-top:8px;">${escapeHtml(auth.keychainCommands.readAccessToken)}
${escapeHtml(auth.keychainCommands.storeApiKey)}</div>
      <div style="display:flex;gap:6px;margin-top:8px;">
        <button id="btn-auth-probe-kc" class="btn-secondary btn-xs">Read Keychain Now</button>
        <button id="btn-auth-refresh" class="btn-secondary btn-xs">Refresh OAuth</button>
      </div>
    </div>

    <div class="card">
      <h3>Connect-RPC Call &amp; Headers</h3>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <select id="rpc-endpoint-sel" class="mini-select" style="flex:1;">
          <option value="getCurrentPeriodUsage">DashboardService/GetCurrentPeriodUsage</option>
          <option value="getPlanInfo">DashboardService/GetPlanInfo</option>
          <option value="getEmail">AuthService/GetEmail</option>
          <option value="availableModels">AiService/AvailableModels</option>
          <option value="getRealtimeVoice">AiService/GetRealtimeVoice</option>
          <option value="mintRealtimeVoiceSecret">AiService/MintRealtimeVoiceSecret (redacted)</option>
        </select>
        <button id="btn-rpc-fire" class="btn-primary btn-xs">Send RPC</button>
      </div>
      <div id="rpc-result-box" class="code-block-sm" style="margin-bottom:8px;">${escapeHtml(JSON.stringify(hdrs.headers, null, 2))}</div>
      <h3 style="margin-top:10px;">5-Byte Connect Envelope Codec</h3>
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <select id="env-flags" class="mini-select"><option value="0">0 (raw proto)</option><option value="1">1 (gzip proto)</option><option value="2">2 (json/end)</option><option value="3">3 (gzip json)</option></select>
        <input id="env-payload" class="text-input" value='{"hello":"cursor-hub"}' />
        <button id="btn-env-inspect" class="btn-secondary btn-xs">Encode</button>
      </div>
      <div id="env-out" class="code-block-sm hidden"></div>
    </div>
  </div>`;

  $('btn-auth-probe-kc').onclick = async () => {
    await api('/api/auth/status?readKeychain=1&decryptSafeStorage=1');
    toast('Re-probed Keychain & Safe Storage sources', 'ok');
    renderGrpcAuthTab(body);
  };
  $('btn-auth-refresh').onclick = async () => {
    try {
      await api('/api/auth/refresh', { method: 'POST' });
      toast('OAuth token refreshed', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  };
  $('btn-rpc-fire').onclick = async () => {
    const endpoint = $('rpc-endpoint-sel').value;
    const payload = endpoint === 'mintRealtimeVoiceSecret' ? { surface: 'desk', language: (state.status?.config?.voiceLang || 'en').split('-')[0] } : {};
    const res = await api('/api/rpc/call', { method: 'POST', body: JSON.stringify({ endpoint, payload }) });
    $('rpc-result-box').textContent = JSON.stringify(res, null, 2);
  };
  $('btn-env-inspect').onclick = async () => {
    const res = await api('/api/rpc/frame-inspect', {
      method: 'POST',
      body: JSON.stringify({ flags: Number($('env-flags').value), payload: $('env-payload').value }),
    });
    const out = $('env-out');
    out.classList.remove('hidden');
    out.textContent = `Header (5B): ${res.headerHex}\nTotal bytes: ${res.encodedBytes}\nChecksum:    ${res.checksumSample}\nDecoded:     ${JSON.stringify(res.decodedFrames)}`;
  };
}

// ---------- vs. AGY Hub Parity Matrix Tab ----------
function renderCompareTab(body) {
  body.innerHTML = `<div class="panel-pad">
    <div class="card">
      <h3><span>Cursor Hub vs. AGY Hub (<code>agy --hub</code> &amp; <code>pengzuhao/agy-hub</code>)</span></h3>
      <p class="muted" style="margin:0 0 10px;font-size:12px;">Side-by-side feature and UI parity audit.</p>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Area</th><th>Capability</th><th>AGY Hub</th><th>Cursor Hub</th><th>Status</th></tr></thead>
          <tbody>
            ${PARITY_MATRIX.map((r) => `<tr>
              <td style="font-weight:600;white-space:nowrap;">${escapeHtml(r.area)}</td>
              <td>${escapeHtml(r.feature)}</td>
              <td class="muted">${escapeHtml(r.agy)}</td>
              <td>${escapeHtml(r.cursor)}</td>
              <td style="white-space:nowrap;"><span class="tag ${r.status === 'Parity' ? 'ok' : r.status === 'Extended' ? 'accent' : 'warn'}">${escapeHtml(r.status)}</span></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  </div>`;
}

// ---------- Autocomplete (/ and @) ----------
function hideAutocomplete() {
  $('autocomplete-menu').classList.add('hidden');
  state.acMode = null;
}

async function handleComposerInput() {
  const val = $('composer-input').value;
  if (val.startsWith('/') && !val.includes(' ')) {
    state.acMode = 'slash';
    const q = val.toLowerCase();
    state.acItems = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
    state.acIndex = 0;
    renderAutocomplete();
    return;
  }
  const atMatch = val.match(/@([^\s]*)$/);
  if (atMatch) {
    state.acMode = 'mention';
    const ws = encodeURIComponent(state.status?.activeWorkspace || '');
    const res = await api(`/api/files/search?workspace=${ws}&q=${encodeURIComponent(atMatch[1])}`).catch(() => ({ files: [] }));
    state.acItems = (res.files || []).slice(0, 10).map((f) => ({ cmd: `@${f.path}`, desc: `${f.size}B` }));
    state.acIndex = 0;
    renderAutocomplete();
    return;
  }
  hideAutocomplete();
}

function renderAutocomplete() {
  const menu = $('autocomplete-menu');
  if (!state.acItems.length) return hideAutocomplete();
  menu.classList.remove('hidden');
  menu.innerHTML = state.acItems
    .map((it, i) => `<div class="ac-item ${i === state.acIndex ? 'selected' : ''}" data-ac-idx="${i}">
      <span class="ac-cmd">${escapeHtml(it.cmd)}</span>
      <span class="ac-desc">${escapeHtml(it.desc)}</span>
    </div>`)
    .join('');
}

function applyAutocomplete(idx) {
  const item = state.acItems[idx];
  if (!item) return;
  const inp = $('composer-input');
  if (state.acMode === 'slash') {
    inp.value = `${item.cmd} `;
  } else {
    inp.value = inp.value.replace(/@([^\s]*)$/, `${item.cmd} `);
  }
  hideAutocomplete();
  inp.focus();
}

// ---------- Settings & Command Palette ----------
async function toggleTheme() {
  const cur = document.documentElement.dataset.theme;
  const next = cur === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  await api('/api/config', { method: 'PATCH', body: JSON.stringify({ theme: next }) }).catch(() => {});
}

function openSettings() {
  const cfg = state.status?.config || {};
  $('settings-body').innerHTML = `
    <div class="card">
      <h3>Appearance &amp; Default UI</h3>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
        <select id="set-default-ui" class="mini-select" title="Default workspace UI"><option value="chat">Default UI: Chat UI</option><option value="tui">Default UI: TUI</option></select>
        <select id="set-theme" class="mini-select"><option value="dark">Dark</option><option value="light">Light</option><option value="auto">Auto</option></select>
        <select id="set-width" class="mini-select"><option value="comfortable">Comfortable width</option><option value="wide">Wide width</option></select>
      </div>
      <label class="checkbox-row"><input id="set-quota" type="checkbox" ${cfg.showQuotaIndicator !== false ? 'checked' : ''} /> Show context &amp; quota pill in composer</label>
    </div>
    <div class="card">
      <h3>macOS Keychain &amp; Cursor Auth Consent</h3>
      <label class="checkbox-row"><input id="set-kc" type="checkbox" ${cfg.keychainPromptConsent ? 'checked' : ''} /> Allow reading <code>cursor-access-token</code> from macOS Keychain</label>
      <label class="checkbox-row"><input id="set-safe" type="checkbox" ${cfg.allowSafeStorageDecrypt ? 'checked' : ''} /> Allow decrypting Cursor.app <code>Cursor Safe Storage</code> v10 tokens</label>
      <label class="checkbox-row"><input id="set-ghost" type="checkbox" ${cfg.ghostMode ? 'checked' : ''} /> Ghost Mode (<code>x-ghost-mode: true</code>)</label>
    </div>
    <div class="card">
      <h3>Voice Mode &amp; Cursor Voice gRPC</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <select id="set-voice-backend" class="mini-select" title="Voice API transport">
          <option value="auto">Auto (Cursor gRPC → Browser)</option>
          <option value="cursor-grpc">Cursor Voice gRPC only</option>
          <option value="browser">Browser Speech API only</option>
        </select>
        <select id="set-voice-id" class="mini-select" title="Cursor / xAI Realtime Voice ID">
          <option value="ara">Voice: ara (default)</option>
          <option value="rex">Voice: rex</option>
          <option value="sal">Voice: sal</option>
          <option value="eve">Voice: eve</option>
          <option value="leo">Voice: leo</option>
        </select>
        <select id="set-voice-lang" class="mini-select" title="Speech language">
          <option value="en-US">English (en-US)</option>
          <option value="vi-VN">Vietnamese (vi-VN)</option>
          <option value="zh-CN">Chinese (zh-CN)</option>
          <option value="ja-JP">Japanese (ja-JP)</option>
        </select>
      </div>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:6px;font-size:12px;">
        <label style="display:flex;align-items:center;gap:6px;">Speed <input id="set-voice-rate" type="range" min="0.7" max="1.6" step="0.1" value="${cfg.voiceRate ?? 1.0}" /></label>
        <label style="display:flex;align-items:center;gap:6px;">Volume <input id="set-voice-vol" type="range" min="0.1" max="1.0" step="0.1" value="${cfg.voiceVolume ?? 0.9}" /></label>
      </div>
      <select id="set-voice-name" class="mini-select" style="width:100%;margin-bottom:6px;" title="Browser TTS fallback voice">
        <option value="">Browser TTS fallback: System default</option>
        ${listSpeechVoices().slice(0, 40).map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('')}
      </select>
      <label class="checkbox-row"><input id="set-voice-spoken" type="checkbox" ${cfg.voiceSpokenReplies !== false ? 'checked' : ''} /> Speak assistant replies in Live Voice mode</label>
      <label class="checkbox-row"><input id="set-voice-approvals" type="checkbox" ${cfg.voiceApprovals !== false ? 'checked' : ''} /> Allow voice tool approvals (<code>send_task</code> loop)</label>
    </div>
    <div class="card">
      <h3>Backend &amp; Hub</h3>
      <div style="display:flex;gap:8px;align-items:center;">
        <select id="set-backend" class="mini-select">
          <option value="auto">Auto (CLI → gRPC → Sim)</option>
          <option value="cli">Cursor / Grok Build CLI</option>
          <option value="acp">ACP stdio</option>
          <option value="grpc">Direct Connect-RPC / gRPC</option>
          <option value="sdk">Cursor SDK Bridge</option>
          <option value="sim">Simulation Mode</option>
        </select>
        <label class="checkbox-row" style="margin:0;"><input id="set-autoadopt" type="checkbox" ${cfg.autoAdoptOnIdle ? 'checked' : ''} /> Auto-adopt workspaces on idle</label>
      </div>
      <div style="margin-top:12px;display:flex;justify-content:flex-end;">
        <button id="btn-save-settings" class="btn-primary btn-xs">Save Settings</button>
      </div>
    </div>`;
  $('set-default-ui').value = cfg.defaultUi || 'chat';
  $('set-theme').value = cfg.theme || 'dark';
  $('set-width').value = cfg.conversationWidth || 'comfortable';
  $('set-backend').value = cfg.backend || 'auto';
  $('set-voice-backend').value = cfg.voiceBackend || 'auto';
  $('set-voice-id').value = cfg.voiceId || 'ara';
  $('set-voice-lang').value = cfg.voiceLang || 'en-US';
  if (cfg.voiceName) $('set-voice-name').value = cfg.voiceName;
  $('btn-save-settings').onclick = async () => {
    const chosenUi = $('set-default-ui').value;
    await api('/api/config', {
      method: 'PATCH',
      body: JSON.stringify({
        defaultUi: chosenUi,
        theme: $('set-theme').value,
        conversationWidth: $('set-width').value,
        showQuotaIndicator: $('set-quota').checked,
        keychainPromptConsent: $('set-kc').checked,
        allowSafeStorageDecrypt: $('set-safe').checked,
        ghostMode: $('set-ghost').checked,
        backend: $('set-backend').value,
        autoAdoptOnIdle: $('set-autoadopt').checked,
        voiceBackend: $('set-voice-backend').value,
        voiceId: $('set-voice-id').value,
        voiceLang: $('set-voice-lang').value,
        voiceName: $('set-voice-name').value,
        voiceRate: Number($('set-voice-rate').value || 1.0),
        voiceVolume: Number($('set-voice-vol').value || 0.9),
        voiceSpokenReplies: $('set-voice-spoken').checked,
        voiceApprovals: $('set-voice-approvals').checked,
      }),
    });
    $('settings-modal').classList.add('hidden');
    switchUiMode(chosenUi);
    await refreshAll();
    toast('Settings saved', 'ok');
  };
  $('settings-modal').classList.remove('hidden');
}

function openPalette() {
  $('palette-modal').classList.remove('hidden');
  const inp = $('palette-input');
  inp.value = '';
  inp.focus();
  renderPalette('');
}

function renderPalette(q) {
  const query = q.toLowerCase().trim();
  const items = [
    ...['review', 'files', 'terminal', 'artifacts', 'workflows', 'plugins', 'hub', 'grpc', 'compare'].map((k) => ({ label: `Open ${TAB_TITLES[k]}`, meta: 'Panel', run: () => openTab(k) })),
    { label: 'Voice Dictation (Cursor StreamStt)', meta: 'F5', run: () => voice.toggleDictate() },
    { label: 'Start / Stop Live Voice Mode (grok-voice-3.0)', meta: 'F6', run: () => voice.toggleLive() },
    { label: 'Switch to Terminal UI (TUI)', meta: 'UI Mode', run: () => switchUiMode('tui') },
    { label: 'Switch to Chat UI', meta: 'UI Mode', run: () => switchUiMode('chat') },
    { label: 'Scheduled Prompts (cron / interval / once)', meta: 'Panel', run: () => openTab('workflows') },
    { label: 'New conversation', meta: 'Action', run: () => createNewThread() },
    { label: 'Toggle Dark / Light theme', meta: 'Theme', run: () => toggleTheme() },
    { label: 'Toggle Split View', meta: 'Ctrl+D', run: () => toggleSplit() },
    { label: 'Open Settings', meta: 'Preferences', run: () => openSettings() },
    ...state.threads.map((t) => ({ label: t.title, meta: 'Thread', run: () => selectThread(t.id) })),
  ].filter((x) => !query || x.label.toLowerCase().includes(query) || x.meta.toLowerCase().includes(query));

  const resEl = $('palette-results');
  resEl.innerHTML = items.map((it, i) => `<div class="palette-row" data-pal-idx="${i}"><span>${escapeHtml(it.label)}</span><span class="muted" style="font-size:11px;">${escapeHtml(it.meta)}</span></div>`).join('');
  resEl._items = items;
}

function toggleSplit() {
  state.splitOpen = !state.splitOpen;
  if (state.splitOpen && (window.innerWidth < 1460 || !$('side-panel').classList.contains('hidden'))) {
    $('overview-panel').classList.add('collapsed');
    $('btn-toggle-overview').classList.remove('active');
    if (window.innerWidth < 1360 && !$('side-panel').classList.contains('hidden')) {
      $('side-panel').classList.add('hidden');
      $('sidepanel-resizer').classList.add('hidden');
      $('btn-toggle-sidepanel').classList.remove('active');
    }
  }
  $('split-chat-pane').classList.toggle('hidden', !state.splitOpen);
  if (state.splitOpen) renderSplitPane();
}

// ---------- Event Wiring ----------
function wireEvents() {
  $('btn-collapse-sidebar').onclick = () => { $('left-sidebar').classList.add('collapsed'); $('btn-expand-sidebar').classList.remove('hidden'); };
  $('btn-expand-sidebar').onclick = () => { $('left-sidebar').classList.remove('collapsed'); $('btn-expand-sidebar').classList.add('hidden'); };
  $('btn-new-thread').onclick = createNewThread;
  $('btn-open-palette').onclick = openPalette;
  $('btn-open-settings').onclick = openSettings;
  $('btn-close-settings').onclick = () => $('settings-modal').classList.add('hidden');
  $('btn-auth-footer').onclick = () => openTab('grpc');
  $('btn-quota-pill').onclick = () => openTab('grpc');
  $('btn-cloud-send').onclick = () => toast('Cloud send: grok cloud send -m "<task>" (requires git origin)', 'ok');
  $('btn-ui-chat').onclick = () => switchUiMode('chat');
  $('btn-ui-tui').onclick = () => switchUiMode('tui');
  $('btn-voice-dictate').onclick = () => voice.toggleDictate();
  $('btn-voice-live').onclick = () => voice.toggleLive();
  $('btn-live-mute').onclick = () => voice.toggleMute();
  $('btn-live-interrupt').onclick = () => voice.interruptSpeech();
  $('btn-live-end').onclick = () => voice.stopLive();
  $('btn-live-sim-turn').onclick = async () => {
    const sample = 'Summarize git status in this workspace';
    voice._setLiveStatus('thinking', `Simulated spoken turn: "${sample}"`, 'simulated');
    const sent = await voice.sendRealtimeText(sample);
    if (!sent) await sendPrompt(sample);
  };
  $('btn-toggle-theme').onclick = toggleTheme;
  $('btn-split-pane').onclick = toggleSplit;
  $('btn-close-split').onclick = toggleSplit;
  $('split-thread-select').onchange = (e) => { state.splitThreadId = e.target.value; renderSplitPane(); };
  $('btn-toggle-overview').onclick = () => {
    const collapsed = $('overview-panel').classList.toggle('collapsed');
    $('btn-toggle-overview').classList.toggle('active', !collapsed);
  };
  $('btn-toggle-sidepanel').onclick = () => {
    if ($('side-panel').classList.contains('hidden')) {
      if (!state.tabs.length) openTab('review');
      else {
        $('side-panel').classList.remove('hidden');
        $('sidepanel-resizer').classList.remove('hidden');
        $('btn-toggle-sidepanel').classList.add('active');
      }
    } else {
      $('side-panel').classList.add('hidden');
      $('sidepanel-resizer').classList.add('hidden');
      $('btn-toggle-sidepanel').classList.remove('active');
    }
  };
  $('btn-close-panel').onclick = () => $('btn-toggle-sidepanel').click();
  $('btn-new-tab').onclick = () => openTab('newtab');
  $('btn-maximize-panel').onclick = () => {
    const max = $('side-panel').classList.toggle('maximized');
    $('maximized-mini-composer').classList.toggle('hidden', !max);
  };
  $('mini-composer-send').onclick = () => {
    const v = $('mini-composer-input').value.trim();
    if (!v) return;
    $('mini-composer-input').value = '';
    sendPrompt(v);
  };

  $('btn-send').onclick = () => sendPrompt();
  $('btn-stop').onclick = async () => {
    if (state.activeThreadId) await api(`/api/threads/${state.activeThreadId}/stop`, { method: 'POST' });
  };
  $('composer-input').addEventListener('input', handleComposerInput);
  $('composer-input').addEventListener('keydown', (e) => {
    if (state.acMode && state.acItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); state.acIndex = (state.acIndex + 1) % state.acItems.length; renderAutocomplete(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); state.acIndex = (state.acIndex - 1 + state.acItems.length) % state.acItems.length; renderAutocomplete(); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); applyAutocomplete(state.acIndex); return; }
      if (e.key === 'Escape') { hideAutocomplete(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  // Customize overview sections menu
  $('btn-customize-overview').onclick = (e) => {
    e.stopPropagation();
    const menu = $('overview-customize-menu');
    const sec = state.status?.config?.overviewSections || {};
    menu.innerHTML = ['subagents', 'artifacts', 'modifiedFiles'].map((k) => `<label><input type="checkbox" data-ov-sec="${k}" ${sec[k] !== false && !(k === 'modifiedFiles' && !sec[k]) ? 'checked' : ''} /> ${k}</label>`).join('');
    menu.classList.toggle('hidden');
  };
  $('overview-customize-menu').onchange = async (e) => {
    const key = e.target.dataset.ovSec;
    if (!key) return;
    const nextSec = { ...(state.status?.config?.overviewSections || {}), [key]: e.target.checked };
    await api('/api/config', { method: 'PATCH', body: JSON.stringify({ overviewSections: nextSec }) });
    state.status.config.overviewSections = nextSec;
    renderOverview();
  };

  // Global click delegation
  document.body.addEventListener('click', async (e) => {
    if (!e.target.closest('.relative')) $('overview-customize-menu').classList.add('hidden');

    const openTabBtn = e.target.closest('[data-open-tab]');
    if (openTabBtn) { openTab(openTabBtn.dataset.openTab); return; }

    const filterBtn = e.target.closest('.filter-chip');
    if (filterBtn) {
      document.querySelectorAll('.filter-chip').forEach((b) => b.classList.remove('active'));
      filterBtn.classList.add('active');
      state.filter = filterBtn.dataset.filter;
      renderThreadsList();
      return;
    }

    const pinBtn = e.target.closest('[data-thread-pin]');
    if (pinBtn) {
      e.stopPropagation();
      const id = pinBtn.dataset.threadPin;
      const cur = state.threads.find((t) => t.id === id);
      await api(`/api/threads/${id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !cur?.pinned }) });
      await refreshAll();
      return;
    }
    const forkBtn = e.target.closest('[data-thread-fork]');
    if (forkBtn) {
      e.stopPropagation();
      const copy = await api(`/api/threads/${forkBtn.dataset.threadFork}/fork`, { method: 'POST' });
      await refreshAll();
      await selectThread(copy.id);
      return;
    }
    const delBtn = e.target.closest('[data-thread-del]');
    if (delBtn) {
      e.stopPropagation();
      await api(`/api/threads/${delBtn.dataset.threadDel}`, { method: 'DELETE' });
      if (state.activeThreadId === delBtn.dataset.threadDel) state.activeThreadId = null;
      await refreshAll();
      return;
    }
    const threadRow = e.target.closest('[data-thread-id]');
    if (threadRow) { await selectThread(threadRow.dataset.threadId); return; }

    const starter = e.target.closest('[data-starter]');
    if (starter) { sendPrompt(starter.dataset.starter); return; }

    const closeTabEl = e.target.closest('[data-close-tab]');
    if (closeTabEl) { e.stopPropagation(); closeTab(closeTabEl.dataset.closeTab); return; }

    const tabItem = e.target.closest('[data-tab-id]');
    if (tabItem) { state.activeTabId = tabItem.dataset.tabId; renderTabBar(); renderActiveTab(); return; }

    const openArt = e.target.closest('[data-open-artifact]');
    if (openArt) { openTab('artifacts', { artifactId: openArt.dataset.openArtifact }); return; }

    const approveArt = e.target.closest('[data-approve-artifact]');
    if (approveArt) {
      await api(`/api/threads/${state.activeThreadId}/artifacts/${approveArt.dataset.approveArtifact}/action`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) });
      await selectThread(state.activeThreadId, false);
      toast('Artifact approved — ready to proceed!', 'ok');
      return;
    }

    const delCmt = e.target.closest('[data-del-comment]');
    if (delCmt) {
      await api(`/api/threads/${state.activeThreadId}/comments/${delCmt.dataset.delComment}`, { method: 'DELETE' });
      await selectThread(state.activeThreadId, false);
      return;
    }

    const acRow = e.target.closest('[data-ac-idx]');
    if (acRow) { applyAutocomplete(Number(acRow.dataset.acIdx)); return; }

    const palRow = e.target.closest('[data-pal-idx]');
    if (palRow) {
      const fn = $('palette-results')._items?.[Number(palRow.dataset.palIdx)]?.run;
      $('palette-modal').classList.add('hidden');
      if (fn) fn();
      return;
    }

    // Review actions
    const stageBtn = e.target.closest('[data-git-stage]');
    if (stageBtn) { e.stopPropagation(); await api('/api/git/stage', { method: 'POST', body: JSON.stringify({ path: stageBtn.dataset.gitStage }) }); renderReviewTab($('side-panel-content')); return; }
    const unstageBtn = e.target.closest('[data-git-unstage]');
    if (unstageBtn) { e.stopPropagation(); await api('/api/git/unstage', { method: 'POST', body: JSON.stringify({ path: unstageBtn.dataset.gitUnstage }) }); renderReviewTab($('side-panel-content')); return; }
    const discardBtn = e.target.closest('[data-git-discard]');
    if (discardBtn) { e.stopPropagation(); await api('/api/git/discard', { method: 'POST', body: JSON.stringify({ path: discardBtn.dataset.gitDiscard }) }); renderReviewTab($('side-panel-content')); return; }
    const revFile = e.target.closest('[data-rev-file]');
    if (revFile) {
      const p = revFile.dataset.revFile;
      state.reviewState.activeFile = p;
      const card = document.querySelector(`[data-diff-path="${CSS.escape(p)}"]`);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const diffCmt = e.target.closest('.diff-cmt-btn');
    if (diffCmt) {
      const file = diffCmt.dataset.file;
      const line = Number(diffCmt.dataset.line);
      const text = prompt(`Inline comment on ${file}:${line}`);
      if (text && state.activeThreadId) {
        await api(`/api/threads/${state.activeThreadId}/comments`, { method: 'POST', body: JSON.stringify({ file, line, text }) });
        await selectThread(state.activeThreadId, false);
        toast(`Comment attached to ${file}:${line}`, 'ok');
      }
      return;
    }

    // File viewer
    const openFile = e.target.closest('[data-open-file]');
    if (openFile) {
      const rel = openFile.dataset.openFile;
      const ws = encodeURIComponent(state.status?.activeWorkspace || '');
      const f = await api(`/api/files/read?workspace=${ws}&path=${encodeURIComponent(rel)}`);
      state.filesState.activePath = f.path;
      state.filesState.content = f.content;
      renderFilesTab($('side-panel-content'));
      return;
    }

    // Hub dir actions
    const actDir = e.target.closest('[data-activate-dir]');
    if (actDir) { await api('/api/hub/dirs', { method: 'POST', body: JSON.stringify({ path: actDir.dataset.activateDir, action: 'activate' }) }); await refreshAll(); renderHubTab($('side-panel-content')); return; }
    const adoptDir = e.target.closest('[data-adopt-dir]');
    if (adoptDir) { await api('/api/hub/dirs', { method: 'POST', body: JSON.stringify({ path: adoptDir.dataset.adoptDir }) }); await refreshAll(); renderHubTab($('side-panel-content')); return; }
    const ignDir = e.target.closest('[data-ignore-dir]');
    if (ignDir) { await api('/api/hub/dirs', { method: 'POST', body: JSON.stringify({ path: ignDir.dataset.ignoreDir, action: 'ignore' }) }); await refreshAll(); renderHubTab($('side-panel-content')); return; }
    const rmDir = e.target.closest('[data-remove-dir]');
    if (rmDir) { await api('/api/hub/dirs', { method: 'DELETE', body: JSON.stringify({ path: rmDir.dataset.removeDir }) }); await refreshAll(); renderHubTab($('side-panel-content')); return; }
    const delSch = e.target.closest('[data-del-sch]');
    if (delSch) { await api(`/api/hub/schedules/${delSch.dataset.delSch}`, { method: 'DELETE' }); renderWorkflowsTab($('side-panel-content')); return; }
  });

  // Palette search
  $('palette-input').oninput = (e) => renderPalette(e.target.value);
  $('palette-modal').onclick = (e) => { if (e.target === $('palette-modal')) $('palette-modal').classList.add('hidden'); };
  $('settings-modal').onclick = (e) => { if (e.target === $('settings-modal')) $('settings-modal').classList.add('hidden'); };

  // Auth gate
  $('btn-auth-gate-submit').onclick = async () => {
    try {
      await api('/api/auth/bootstrap', { method: 'POST', body: JSON.stringify({ token: $('auth-gate-token').value.trim() }) });
      $('auth-gate').classList.add('hidden');
      await refreshAll();
    } catch (err) {
      $('auth-gate-error').textContent = err.message;
      $('auth-gate-error').classList.remove('hidden');
    }
  };

  // Commit modal
  $('btn-commit-cancel').onclick = () => $('commit-modal').classList.add('hidden');
  $('btn-commit-suggest').onclick = async () => {
    const res = await api(`/api/git/suggest-commit?workspace=${encodeURIComponent(state.status?.activeWorkspace || '')}`);
    $('commit-msg-input').value = res.message;
  };
  $('btn-commit-confirm').onclick = async () => {
    try {
      await api('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({
          workspace: state.status?.activeWorkspace,
          message: $('commit-msg-input').value,
          includeUnstaged: $('commit-include-unstaged').checked,
          amend: $('commit-amend').checked,
        }),
      });
      $('commit-modal').classList.add('hidden');
      $('commit-msg-input').value = '';
      toast('Committed changes', 'ok');
      await refreshAll();
      renderReviewTab($('side-panel-content'));
    } catch (err) {
      $('commit-modal-error').textContent = err.message;
      $('commit-modal-error').classList.remove('hidden');
    }
  };

  // Side panel resizer drag
  let resizing = false;
  $('sidepanel-resizer').onmousedown = () => { resizing = true; };
  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const w = Math.max(320, Math.min(window.innerWidth * 0.76, window.innerWidth - e.clientX));
    $('side-panel').style.width = `${w}px`;
  });
  window.addEventListener('mouseup', () => { resizing = false; });

  // Keyboard shortcuts matching agy --hub
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); $('btn-toggle-sidepanel').click(); }
    else if (mod && e.altKey && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btn-toggle-overview').click(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); if (!$('side-panel').classList.contains('hidden')) $('btn-maximize-panel').click(); }
    else if (mod && e.key.toLowerCase() === 'd' && !e.shiftKey && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'INPUT') { e.preventDefault(); toggleSplit(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      const reopened = state.closedTabs.pop();
      if (reopened) openTab(reopened.type, { title: reopened.title });
    } else if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); openTab('files'); }
    else if (e.key === 'F5' || (mod && e.shiftKey && e.code === 'Space')) { e.preventDefault(); voice.toggleDictate(); }
    else if (e.key === 'F6') { e.preventDefault(); voice.toggleLive(); }
    else if (e.key === 'Escape') {
      $('palette-modal').classList.add('hidden');
      $('settings-modal').classList.add('hidden');
      $('commit-modal').classList.add('hidden');
      hideAutocomplete();
    }
  });
}

// Init
wireEvents();
ensureAuthenticated().then((ok) => {
  if (ok) refreshAll();
});
