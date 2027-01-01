// Browser Terminal UI (TUI) renderer & controller for Cursor Hub
// Mirrors Grok Build TUI aesthetics with full Voice (F5), Live Voice (F6), and Scheduled Prompts support.

const ASCII_WAVES = [
  '▁▂▃▅▃▂▁▂',
  '▂▄▆█▆▄▂▁',
  '▄▆█▆▄▂▃▆',
  '▆█▆▃▁▂▄▆',
  '▃▁▂▄▆█▆▃',
];

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtShortTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const diff = ts - Date.now();
  if (diff > 0 && diff < 3_600_000) return `in ${Math.max(1, Math.round(diff / 60_000))}m`;
  if (diff > 0 && diff < 86_400_000) return `in ${Math.round(diff / 3_600_000)}h`;
  return d.toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

export class WebTuiController {
  constructor(hooks) {
    // { getState, getVoiceState, sendPrompt, voice, onSwitchUi, onOpenTab, onApi, onToast, onSelectThread }
    this.hooks = hooks;
    this.history = [];
    this.histIdx = -1;
    this.showSchedules = false;
    this.schedules = [];
    this.waveTick = 0;
    this.waveTimer = null;
    this.mounted = false;
  }

  _startWave() {
    if (this.waveTimer) return;
    this.waveTimer = setInterval(() => {
      const el = document.getElementById('tui-ascii-wave');
      if (!el) return;
      const vs = this.hooks.getVoiceState();
      if (!vs.liveActive || vs.muted) {
        el.textContent = '▁▁▁▁▁▁▁▁';
        return;
      }
      el.textContent = ASCII_WAVES[this.waveTick++ % ASCII_WAVES.length];
    }, 220);
  }

  async refreshSchedules() {
    try {
      const data = await this.hooks.onApi('/api/hub/schedules');
      this.schedules = data.schedules || [];
    } catch {
      this.schedules = [];
    }
  }

  mount(container) {
    if (!container) return;
    if (!this.mounted) {
      this.mounted = true;
      container.innerHTML = `
        <div class="tui-frame">
          <div class="tui-banner" id="tui-banner"></div>
          <div class="tui-transcript" id="tui-transcript" role="log" aria-live="polite"></div>
          <div class="tui-schedules-drawer hidden" id="tui-schedules-drawer"></div>
          <div class="tui-voice-strip" id="tui-voice-strip">
            <div class="tui-voice-left">
              <span class="tui-wave" id="tui-ascii-wave">▁▁▁▁▁▁▁▁</span>
              <span class="tui-voice-state" id="tui-voice-state">VOICE IDLE</span>
              <span class="tui-voice-transport" id="tui-voice-transport">Cursor gRPC</span>
              <span class="tui-voice-line" id="tui-voice-line">Press F5 to dictate (StreamStt) or F6 for Live Voice (grok-voice-3.0).</span>
            </div>
            <div class="tui-voice-btns">
              <button id="tui-btn-dictate" class="tui-keybtn" title="Voice dictation (F5)">[F5 Mic]</button>
              <button id="tui-btn-live" class="tui-keybtn" title="Toggle Live Voice (F6)">[F6 Live]</button>
              <button id="tui-btn-sim" class="tui-keybtn hidden" title="Simulate spoken Live Voice turn">[Sim]</button>
              <button id="tui-btn-mute" class="tui-keybtn hidden" title="Mute / unmute">[Mute]</button>
              <button id="tui-btn-int" class="tui-keybtn hidden" title="Interrupt speech">[Int]</button>
              <button id="tui-btn-sched" class="tui-keybtn" title="Toggle scheduled prompts (/schedule)">[Sched]</button>
            </div>
          </div>
          <div class="tui-prompt-bar">
            <span class="tui-prompt-sigil">❯</span>
            <input id="tui-input" class="tui-input" type="text" placeholder="Type prompt or /voice [dictate|live|sim], /schedule, /model, /ui chat, /help…" autocomplete="off" />
            <button id="tui-btn-send" class="tui-keybtn primary">Enter ↵</button>
          </div>
          <div class="tui-footer-hints">
            <span>/voice live · /voice dictate · /schedule · /usage · /diff · /ui chat · ↑↓ history</span>
            <span id="tui-footer-backend">backend=sim</span>
          </div>
        </div>`;

      document.getElementById('tui-btn-dictate').onclick = () => this.hooks.voice.toggleDictate();
      document.getElementById('tui-btn-live').onclick = () => this.hooks.voice.toggleLive();
      document.getElementById('tui-btn-sim').onclick = async () => {
        const sample = 'Summarize git status in this workspace';
        this.hooks.voice._setLiveStatus('thinking', `Simulated spoken turn: "${sample}"`, 'simulated');
        const sent = await this.hooks.voice.sendRealtimeText(sample);
        if (!sent) await this.hooks.sendPrompt(sample);
      };
      document.getElementById('tui-btn-mute').onclick = () => this.hooks.voice.toggleMute();
      document.getElementById('tui-btn-int').onclick = () => this.hooks.voice.interruptSpeech();
      document.getElementById('tui-btn-sched').onclick = async () => {
        this.showSchedules = !this.showSchedules;
        if (this.showSchedules) await this.refreshSchedules();
        this.render();
      };
      document.getElementById('tui-btn-send').onclick = () => this.submit();

      const inp = document.getElementById('tui-input');
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.submit();
        } else if (e.key === 'ArrowUp') {
          if (this.history.length) {
            e.preventDefault();
            this.histIdx = this.histIdx < 0 ? this.history.length - 1 : Math.max(0, this.histIdx - 1);
            inp.value = this.history[this.histIdx] || '';
          }
        } else if (e.key === 'ArrowDown') {
          if (this.histIdx >= 0) {
            e.preventDefault();
            this.histIdx++;
            if (this.histIdx >= this.history.length) { this.histIdx = -1; inp.value = ''; }
            else inp.value = this.history[this.histIdx] || '';
          }
        }
      });
      this._startWave();
    }
    this.render();
  }

  async submit() {
    const inp = document.getElementById('tui-input');
    if (!inp) return;
    const raw = inp.value.trim();
    if (!raw) return;
    inp.value = '';
    this.history.push(raw);
    if (this.history.length > 80) this.history.shift();
    this.histIdx = -1;

    if (raw === '/ui chat') { this.hooks.onSwitchUi('chat'); return; }
    if (raw === '/ui tui') { this.hooks.onSwitchUi('tui'); return; }
    if (raw === '/help') {
      this.hooks.onToast('TUI cmds: /voice [dictate|live|sim|mute|int|stop] · /schedule · /review · /auth · /hub · /ui chat', 'ok');
      return;
    }
    if (raw === '/schedule' || raw === '/schedule list') {
      this.showSchedules = true;
      await this.refreshSchedules();
      this.render();
      return;
    }
    if (raw.startsWith('/schedule add ')) {
      const parts = raw.slice(14).trim().split(/\s+/);
      const spec = parts.shift() || '';
      const prompt = parts.join(' ').trim();
      if (!spec || !prompt) {
        this.hooks.onToast('Usage: /schedule add 30m Summarize git status', 'err');
        return;
      }
      await this.hooks.onApi('/api/hub/schedules', {
        method: 'POST',
        body: JSON.stringify({ name: prompt.slice(0, 42), prompt, kind: 'interval', interval: spec }),
      });
      this.showSchedules = true;
      await this.refreshSchedules();
      this.render();
      this.hooks.onToast(`Scheduled "${prompt.slice(0, 28)}" every ${spec}`, 'ok');
      return;
    }
    if (raw === '/voice mute') { this.hooks.voice.toggleMute(); return; }
    if (raw === '/voice interrupt' || raw === '/voice int') { this.hooks.voice.interruptSpeech(); return; }
    if (raw === '/voice stop' || raw === '/voice end') { this.hooks.voice.stopLive(); this.hooks.voice.stopDictate(); return; }
    if (raw === '/voice sim') {
      if (!this.hooks.getVoiceState().liveActive) await this.hooks.voice.startLive();
      await this.hooks.sendPrompt('Summarize git status in this workspace');
      return;
    }
    await this.hooks.sendPrompt(raw);
    this.render();
  }

  render() {
    const st = this.hooks.getState();
    const vs = this.hooks.getVoiceState();
    const banner = document.getElementById('tui-banner');
    const trans = document.getElementById('tui-transcript');
    const drawer = document.getElementById('tui-schedules-drawer');
    if (!banner || !trans) return;

    const ws = st.status?.activeWorkspace?.split('/').filter(Boolean).pop() || 'workspace';
    const branch = st.status?.git?.branch || 'no-git';
    const delta = `+${st.status?.git?.totals?.added || 0}/-${st.status?.git?.totals?.deleted || 0}`;
    const eff = st.status?.backendEffective || 'sim';
    const model = document.getElementById('sel-model')?.value || 'auto';
    const mode = document.getElementById('sel-mode')?.value || 'agent';
    const effort = document.getElementById('sel-effort')?.value || 'high';

    banner.innerHTML = `
      <span class="tui-title">CURSOR HUB TUI</span>
      <span class="tui-meta">${esc(ws)} (${esc(branch)} ${esc(delta)})</span>
      <span class="tui-meta">model=${esc(model)} · mode=${esc(mode)} · effort=${esc(effort)}</span>
      <span class="tui-badge ${eff === 'sim' ? 'sim' : 'ok'}">${esc(eff.toUpperCase())}</span>`;

    const footerB = document.getElementById('tui-footer-backend');
    if (footerB) footerB.textContent = `backend=${eff} · port=${st.status?.port || 4400}`;

    // Transcript lines
    const msgs = st.activeThread?.messages || [];
    const blocks = msgs.map((m) => {
      if (m.role === 'user') {
        return `<div class="tui-turn tui-user"><span class="tui-prompt-sigil">❯</span> <span>${esc(m.content)}</span>${m.scheduled ? ' <span class="tui-badge sim">SCHEDULED</span>' : ''}</div>`;
      }
      const tools = (m.toolCalls || []).map((tc, i, arr) => {
        const prefix = i === arr.length - 1 ? '└─' : '├─';
        return `<div class="tui-tool">${prefix} ${esc(tc.toolName || 'tool')} <span class="tui-dim">${esc(JSON.stringify(tc.args || {}).slice(0, 72))}</span></div>`;
      }).join('');
      const think = m.thinking ? `<div class="tui-dim">  ⋯ ${esc(m.thinking.slice(0, 140))}</div>` : '';
      return `<div class="tui-turn tui-assistant">
        <div class="tui-asst-head">${m.simulated ? '<span class="tui-badge sim">SIM</span> ' : '<span class="tui-badge ok">AGENT</span> '}${m.scheduled ? '<span class="tui-badge sim">CRON</span> ' : ''}<span class="tui-dim">${esc(m.backend || eff)}</span></div>
        ${think}${tools}<pre class="tui-pre">${esc(m.content || '')}</pre>
      </div>`;
    });

    if (st.isStreaming) {
      const d = st.streamDraft || {};
      const tools = (d.toolCalls || []).map((tc) => `<div class="tui-tool">├─ ${esc(tc.toolName || 'tool')}</div>`).join('');
      blocks.push(`<div class="tui-turn tui-assistant"><div class="tui-asst-head"><span class="tui-badge ok">STREAMING</span></div>${tools}<pre class="tui-pre">${esc(d.text || '')}<span class="tui-cursor">▍</span></pre></div>`);
    }

    trans.innerHTML = blocks.join('') || `<div class="tui-dim">Ready. Type a prompt, /schedule, /voice dictate (F5), or /voice live (F6).</div>`;
    trans.scrollTop = trans.scrollHeight;

    // Voice strip
    const stateEl = document.getElementById('tui-voice-state');
    const trEl = document.getElementById('tui-voice-transport');
    const lineEl = document.getElementById('tui-voice-line');
    const strip = document.getElementById('tui-voice-strip');
    const dicBtn = document.getElementById('tui-btn-dictate');
    const liveBtn = document.getElementById('tui-btn-live');
    const simBtn = document.getElementById('tui-btn-sim');
    const muteBtn = document.getElementById('tui-btn-mute');
    const intBtn = document.getElementById('tui-btn-int');

    const transportNames = {
      idle: 'Cursor gRPC',
      'cursor-stream-stt': 'StreamStt (gRPC)',
      'cursor-realtime-ws': 'grok-voice-3.0 (WS)',
      'cursor-tts': 'TextToSpeech (gRPC)',
      'browser-speech': 'Browser Speech',
      simulated: 'No Cursor Token',
    };

    if (stateEl) {
      if (vs.dictating) stateEl.textContent = 'REC · DICTATE';
      else if (vs.liveActive) stateEl.textContent = vs.liveStatus === 'simulated' ? 'SIMULATED LIVE' : vs.liveStatus.toUpperCase();
      else stateEl.textContent = 'VOICE IDLE';
    }
    if (trEl) trEl.textContent = transportNames[vs.transport] || 'Cursor gRPC';
    if (lineEl) lineEl.textContent = vs.lastTranscript || 'Press F5 to dictate (StreamStt) or F6 for Live Voice (grok-voice-3.0).';
    if (strip) {
      strip.classList.toggle('live', Boolean(vs.liveActive && vs.liveStatus !== 'simulated'));
      strip.classList.toggle('sim', Boolean(vs.liveActive && vs.liveStatus === 'simulated'));
      strip.classList.toggle('rec', Boolean(vs.dictating));
    }
    if (dicBtn) dicBtn.classList.toggle('active', Boolean(vs.dictating));
    if (liveBtn) liveBtn.classList.toggle('active', Boolean(vs.liveActive));
    if (simBtn) simBtn.classList.toggle('hidden', !vs.simulatedMic);
    if (muteBtn) { muteBtn.classList.toggle('hidden', !vs.liveActive); muteBtn.textContent = vs.muted ? '[Unmute]' : '[Mute]'; }
    if (intBtn) intBtn.classList.toggle('hidden', !vs.liveActive);

    // Schedules drawer
    if (drawer) {
      drawer.classList.toggle('hidden', !this.showSchedules);
      if (this.showSchedules) {
        const rows = this.schedules.map((s) => {
          const spec = s.kind === 'interval' ? `every ${s.interval}` : s.kind === 'once' ? `once ${String(s.runAt || '').slice(0, 16)}` : s.cron;
          return `<div class="tui-sch-row">
            <span><span class="tui-badge ${s.enabled === false ? 'dim' : 'ok'}">${s.enabled === false ? 'PAUSED' : 'ON'}</span> <strong>${esc(s.name)}</strong> <span class="tui-dim">${esc(spec)} · next ${esc(fmtShortTime(s.nextRunAt))} · runs=${s.runCount || 0}</span></span>
            <span class="tui-sch-acts">
              <button class="tui-keybtn" data-tui-sch-run="${esc(s.id)}">Run</button>
              <button class="tui-keybtn" data-tui-sch-toggle="${esc(s.id)}" data-enabled="${s.enabled !== false}">${s.enabled === false ? 'Resume' : 'Pause'}</button>
              ${s.lastThreadId ? `<button class="tui-keybtn" data-tui-sch-open="${esc(s.lastThreadId)}">Open</button>` : ''}
              <button class="tui-keybtn" data-tui-sch-del="${esc(s.id)}">Del</button>
            </span>
          </div>`;
        }).join('');
        drawer.innerHTML = `<div class="tui-sch-head"><span>SCHEDULED PROMPTS (${this.schedules.length})</span><span class="tui-dim">Tip: /schedule add 30m Summarize git status</span></div>${rows || '<div class="tui-dim" style="padding:4px 0;">No scheduled prompts yet.</div>'}`;

        drawer.querySelectorAll('[data-tui-sch-run]').forEach((b) => {
          b.onclick = async () => {
            const id = b.dataset.tuiSchRun;
            this.hooks.onToast('Running scheduled prompt…', 'ok');
            try {
              const r = await this.hooks.onApi(`/api/hub/schedules/${encodeURIComponent(id)}/run`, { method: 'POST' });
              await this.refreshSchedules();
              this.render();
              if (r.threadId) this.hooks.onToast(`Completed -> thread ${r.threadId}`, 'ok');
            } catch (err) { this.hooks.onToast(err.message, 'err'); }
          };
        });
        drawer.querySelectorAll('[data-tui-sch-toggle]').forEach((b) => {
          b.onclick = async () => {
            const id = b.dataset.tuiSchToggle;
            const enabled = b.dataset.enabled !== 'true';
            await this.hooks.onApi(`/api/hub/schedules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
            await this.refreshSchedules();
            this.render();
          };
        });
        drawer.querySelectorAll('[data-tui-sch-open]').forEach((b) => {
          b.onclick = () => this.hooks.onSelectThread(b.dataset.tuiSchOpen);
        });
        drawer.querySelectorAll('[data-tui-sch-del]').forEach((b) => {
          b.onclick = async () => {
            await this.hooks.onApi(`/api/hub/schedules/${encodeURIComponent(b.dataset.tuiSchDel)}`, { method: 'DELETE' });
            await this.refreshSchedules();
            this.render();
          };
        });
      }
    }
  }
}
