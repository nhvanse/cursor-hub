import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { APP_NAME, APP_VERSION, loadConfig, redactSensitive, saveConfig } from './config.mjs';
import { resolveAuthCredentials } from './auth.mjs';
import { CursorGrpcClient } from './grpc-client.mjs';
import { realtimeVoiceRelay } from './realtime-voice.mjs';
import { getPrimaryCli, probeCliStatus, runCliPrompt } from './cli-adapter.mjs';
import { getSimulatedUsage, runSimulatedTurn } from './simulator.mjs';
import { getGitStatus } from './git.mjs';
import { store } from './store.mjs';
import { PromptScheduler, computeNextRunAt, normalizeScheduleInput } from './scheduler.mjs';

const execFileAsync = promisify(execFile);

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  blue: '\x1b[38;5;75m',
  green: '\x1b[38;5;78m',
  amber: '\x1b[38;5;215m',
  red: '\x1b[38;5;203m',
  gray: '\x1b[38;5;244m',
};

const WAVE_FRAMES = [
  '▁▂▃▄▆▄▃▂▁',
  '▂▄▆█▆▄▂▁▂',
  '▄▆█▆▄▂▁▃▆',
  '▆█▆▃▁▂▄▆█',
  '▃▁▂▄▆█▆▃▁',
];

export async function detectMicRecorder() {
  const candidates = [
    { bin: 'rec', args: (s) => ['-q', '-r', '16000', '-c', '1', '-e', 'signed-integer', '-b', '16', '-t', 'raw', '-', 'trim', '0', String(s)] },
    { bin: 'arecord', args: (s) => ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-d', String(s), '-t', 'raw'] },
    { bin: 'sox', args: (s) => ['-q', '-d', '-r', '16000', '-c', '1', '-e', 'signed-integer', '-b', '16', '-t', 'raw', '-', 'trim', '0', String(s)] },
    { bin: 'ffmpeg', args: (s) => ['-loglevel', 'quiet', '-f', process.platform === 'darwin' ? 'avfoundation' : 'alsa', '-i', process.platform === 'darwin' ? ':0' : 'default', '-ar', '16000', '-ac', '1', '-f', 's16le', '-t', String(s), 'pipe:1'] },
  ];
  for (const c of candidates) {
    try {
      const { stdout } = await execFileAsync('which', [c.bin], { timeout: 2000 });
      const binPath = stdout.trim().split('\n')[0];
      if (binPath) return { ...c, path: binPath };
    } catch {
      // continue
    }
  }
  return null;
}

function formatShortTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

export async function runCliTui(options = {}) {
  const cfg = loadConfig();
  const cwd = options.cwd || cfg.activeWorkspace || process.cwd();
  let model = options.model || cfg.defaultModel || 'auto';
  let mode = options.mode || cfg.defaultMode || 'agent';
  let effort = cfg.defaultEffort || 'high';
  let liveActive = false;
  let liveMuted = false;
  let liveSessionId = null;
  let liveSimulated = false;
  let waveTick = 0;

  store.ensureLoaded();
  const thread = store.createThread({
    title: 'CLI TUI Session',
    workspace: cwd,
    model,
    mode,
    effort,
    permission: cfg.defaultPermission || 'auto-review',
    backend: cfg.backend || 'auto',
  });

  async function resolveEffectiveBackend() {
    const auth = await resolveAuthCredentials();
    const cli = await getPrimaryCli();
    if (cfg.backend === 'cli' && cli) return { backend: 'cli', auth, cli };
    if (cfg.backend === 'grpc' && auth.authenticated) return { backend: 'grpc', auth, cli };
    if (cfg.backend === 'sim') return { backend: 'sim', auth, cli };
    if (cli) {
      const st = await probeCliStatus().catch(() => ({ authenticated: false }));
      if (st.authenticated) return { backend: 'cli', auth, cli };
    }
    if (auth.authenticated) return { backend: 'grpc', auth, cli };
    return { backend: 'sim', auth, cli };
  }

  async function runPromptText(promptText, targetThread = thread, { quiet = false } = {}) {
    const { backend, auth } = await resolveEffectiveBackend();
    if (!quiet) {
      const badge = backend === 'sim' ? `${C.amber}[SIM]${C.reset}` : `${C.green}[${backend.toUpperCase()}]${C.reset}`;
      process.stdout.write(`${badge} ${C.dim}${model} · ${mode} · ${effort}${C.reset}\n`);
    }
    store.appendMessage(targetThread.id, { role: 'user', content: promptText });
    let fullText = '';
    const onEvt = (evt) => {
      if (evt.type === 'delta' || evt.type === 'assistant') {
        const chunk = evt.text || '';
        fullText += chunk;
        if (!quiet) process.stdout.write(chunk);
      } else if (evt.type === 'thinking' && !quiet && evt.text) {
        process.stdout.write(`${C.dim}  ⋯ ${evt.text.replace(/\n/g, ' ').slice(0, 120)}${C.reset}\n`);
      } else if (evt.type === 'tool_call' && !quiet) {
        process.stdout.write(`${C.gray}  ├─ ${evt.toolName || 'tool'}${evt.args ? ' ' + JSON.stringify(evt.args).slice(0, 90) : ''}${C.reset}\n`);
      }
    };

    try {
      if (backend === 'cli') {
        await runCliPrompt({ prompt: promptText, cwd: targetThread.workspace, model, mode, permission: cfg.defaultPermission, effort, resumeSessionId: targetThread.sessionId, apiKey: auth.apiKey || null }, onEvt);
      } else if (backend === 'grpc') {
        const client = new CursorGrpcClient();
        await client.streamChat([{ role: 'user', content: promptText }], model, { conversationId: targetThread.id, chatModeEnum: mode === 'ask' ? 1 : 3 }, onEvt);
      } else {
        await runSimulatedTurn({ prompt: promptText, cwd: targetThread.workspace, model, mode, effort }, onEvt);
      }
    } catch (err) {
      if (!quiet) process.stdout.write(`\n${C.red}Error: ${redactSensitive(err.message)}${C.reset}\n`);
      throw err;
    }

    if (!quiet) process.stdout.write('\n\n');
    store.appendMessage(targetThread.id, { role: 'assistant', content: fullText || '(empty reply)', backend, simulated: backend === 'sim' });
    return { threadId: targetThread.id, preview: fullText.slice(0, 160), text: fullText };
  }

  const scheduler = new PromptScheduler({
    store,
    executePrompt: async (sch) => {
      const schThread = store.createThread({
        title: `[Scheduled] ${sch.name}`,
        workspace: sch.workspace || cwd,
        model: sch.model || model,
        mode: sch.mode || mode,
        effort: sch.effort || effort,
      });
      return runPromptText(sch.prompt, schThread, { quiet: true });
    },
  });
  scheduler.on('update', (ev) => {
    if (ev.type === 'completed') {
      console.log(`\n${C.amber}⏰ [Scheduled] ${ev.name}${C.reset} completed -> thread ${ev.threadId}: ${ev.preview.slice(0, 90)}`);
    } else if (ev.type === 'error') {
      console.log(`\n${C.red}⏰ [Scheduled] ${ev.name} failed:${C.reset} ${ev.error}`);
    }
  });
  scheduler.start();

  async function printBanner() {
    const git = await getGitStatus(cwd).catch(() => ({ branch: '', totals: { added: 0, deleted: 0 } }));
    const { backend, cli } = await resolveEffectiveBackend();
    const rec = await detectMicRecorder();
    const voiceState = liveActive
      ? (liveMuted ? `${C.gray}MUTED${C.reset}` : liveSimulated ? `${C.amber}LIVE · SIM${C.reset}` : `${C.green}LIVE · grok-voice-3.0${C.reset}`)
      : `${C.gray}Voice idle${C.reset}`;
    const line = '─'.repeat(72);
    console.log(`${C.blue}╭${line}╮${C.reset}`);
    console.log(`${C.blue}│${C.reset} ${C.bold}${APP_NAME} TUI v${APP_VERSION}${C.reset}  ${C.dim}mode=${mode} model=${model} backend=${backend}${C.reset}`);
    console.log(`${C.blue}│${C.reset} ${C.dim}cwd:${C.reset} ${cwd}  ${git.branch ? `${C.green}${git.branch}${C.reset} (+${git.totals?.added || 0}/-${git.totals?.deleted || 0})` : ''}`);
    console.log(`${C.blue}│${C.reset} ${C.dim}cli:${C.reset} ${cli ? `${cli.name} (${cli.version})` : 'none'}  ${C.dim}mic:${C.reset} ${rec ? rec.bin : 'none'}  ${voiceState}`);
    console.log(`${C.blue}╰${line}╯${C.reset}`);
    console.log(`${C.dim}Commands: /voice [dictate|live|sim|mute|int|stop] · /schedule [list|add|run|pause|resume|del] · /ui [chat|tui] · /usage · /model · /mode · /help · /quit${C.reset}\n`);
  }

  async function handleVoiceCmd(sub, rest) {
    if (sub === 'status' || !sub) {
      const auth = await resolveAuthCredentials();
      const rec = await detectMicRecorder();
      console.log(`${C.bold}Voice Status${C.reset}: auth=${auth.authenticated ? 'OK' : 'UNAUTH (no Cursor token)'}  recorder=${rec ? rec.bin : 'none detected'}  live=${liveActive}  muted=${liveMuted}`);
      console.log(`${C.dim}Endpoints: AiService/StreamStt (16 kHz PCM16), GetRealtimeVoice, MintRealtimeVoiceSecret -> grok-voice-3.0${C.reset}`);
      return;
    }
    if (sub === 'dictate') {
      const rec = await detectMicRecorder();
      const auth = await resolveAuthCredentials();
      if (!rec || !auth.authenticated) {
        console.log(`${C.amber}[Simulated Mic]${C.reset} ${!rec ? 'No CLI mic recorder (rec/arecord/sox/ffmpeg) found.' : 'No Cursor auth token found.'} Configure macOS Keychain / install sox to stream PCM16 to AiService/StreamStt.`);
        return;
      }
      const secs = 4;
      console.log(`${C.blue}● Recording ${secs}s via ${rec.bin} -> AiService/StreamStt…${C.reset}`);
      const pcmBuf = await new Promise((resolve, reject) => {
        const chunks = [];
        const p = spawn(rec.path, rec.args(secs));
        p.stdout.on('data', (d) => chunks.push(d));
        p.on('error', reject);
        p.on('close', () => resolve(Buffer.concat(chunks)));
      });
      const res = await new CursorGrpcClient().streamStt({ chunks: [pcmBuf.toString('base64')], language: cfg.voiceLang || 'en' });
      console.log(`${C.green}Transcript:${C.reset} ${res.text || '(empty)'}`);
      if (res.text) await runPromptText(res.text);
      return;
    }
    if (sub === 'live') {
      if (liveActive) {
        if (liveSessionId) realtimeVoiceRelay.closeSession(liveSessionId);
        liveSessionId = null;
        liveActive = false;
        liveMuted = false;
        liveSimulated = false;
        console.log(`${C.dim}Live Voice ended.${C.reset}`);
        return;
      }
      liveActive = true;
      liveMuted = false;
      const auth = await resolveAuthCredentials();
      if (auth.authenticated) {
        try {
          const sess = await realtimeVoiceRelay.createSession({
            grpcClient: new CursorGrpcClient(),
            language: cfg.voiceLang || 'en',
            voiceId: cfg.voiceId || 'ara',
          });
          liveSessionId = sess.id;
          liveSimulated = false;
          console.log(`${C.green}LIVE · ${sess.model} (${sess.voiceId})${C.reset} ${WAVE_FRAMES[0]} Connected via MintRealtimeVoiceSecret (server-side WS relay).`);
          return;
        } catch (err) {
          console.log(`${C.amber}Realtime gRPC fallback:${C.reset} ${redactSensitive(err.message)}`);
        }
      }
      liveSimulated = true;
      console.log(`${C.amber}SIMULATED LIVE${C.reset} ${WAVE_FRAMES[waveTick++ % WAVE_FRAMES.length]} No Cursor token or live mic detected — use /voice sim [prompt] or type any prompt.`);
      return;
    }
    if (sub === 'sim') {
      if (!liveActive) { liveActive = true; liveSimulated = true; }
      const p = rest || 'Summarize git status in this workspace';
      console.log(`${C.amber}SIMULATED LIVE${C.reset} ${WAVE_FRAMES[waveTick++ % WAVE_FRAMES.length]} Spoken turn: "${p}"`);
      if (liveSessionId) {
        realtimeVoiceRelay.sendTextTurn(liveSessionId, p);
      } else {
        await runPromptText(p);
      }
      return;
    }
    if (sub === 'mute') {
      liveMuted = !liveMuted;
      console.log(liveMuted ? `${C.gray}Microphone muted.${C.reset}` : `${C.green}Microphone unmuted.${C.reset}`);
      return;
    }
    if (sub === 'interrupt' || sub === 'int') {
      if (liveSessionId) realtimeVoiceRelay.interrupt(liveSessionId);
      console.log(`${C.dim}Interrupted speech output.${C.reset}`);
      return;
    }
    if (sub === 'stop' || sub === 'end') {
      if (liveSessionId) realtimeVoiceRelay.closeSession(liveSessionId);
      liveSessionId = null;
      liveActive = false;
      liveMuted = false;
      liveSimulated = false;
      console.log(`${C.dim}Voice / Live stopped.${C.reset}`);
      return;
    }
    console.log(`${C.dim}Usage: /voice [status|dictate|live|sim <prompt>|mute|interrupt|stop]${C.reset}`);
  }

  async function handleScheduleCmd(sub, rest) {
    if (!sub || sub === 'list') {
      const list = store.listSchedules();
      if (!list.length) {
        console.log(`${C.dim}No scheduled prompts. Try: /schedule add 30m Summarize git status${C.reset}`);
        return;
      }
      for (const s of list) {
        const spec = s.kind === 'interval' ? `every ${s.interval}` : s.kind === 'once' ? `once ${s.runAt}` : `cron ${s.cron}`;
        const st = s.enabled === false ? `${C.gray}paused${C.reset}` : `${C.green}active${C.reset}`;
        console.log(`  ${C.bold}${s.id}${C.reset} [${st}] ${s.name} — ${spec} · next=${formatShortTime(s.nextRunAt)} · runs=${s.runCount || 0} (${s.lastStatus || 'never'})`);
      }
      return;
    }
    if (sub === 'add') {
      const parts = rest.trim().split(/\s+/);
      const spec = parts.shift() || '';
      const prompt = parts.join(' ').trim();
      if (!spec || !prompt) {
        console.log(`${C.dim}Usage: /schedule add <30m|2h|1d> <prompt...>${C.reset}`);
        return;
      }
      const normalized = normalizeScheduleInput({ name: prompt.slice(0, 42), prompt, kind: 'interval', interval: spec }, cwd);
      const created = store.addSchedule(normalized);
      console.log(`${C.green}Scheduled${C.reset} ${created.id}: "${created.name}" every ${created.interval} (next ${formatShortTime(created.nextRunAt)})`);
      return;
    }
    if (sub === 'run' && rest) {
      const r = await scheduler.runNow(rest.trim(), { scheduled: false });
      console.log(`${C.green}Completed${C.reset} ${rest.trim()} -> thread ${r.threadId}: ${r.preview.slice(0, 120)}`);
      return;
    }
    if ((sub === 'pause' || sub === 'resume') && rest) {
      const id = rest.trim();
      const enabled = sub === 'resume';
      const existing = store.getSchedule(id);
      if (!existing) { console.log(`${C.red}Not found: ${id}${C.reset}`); return; }
      const updated = store.updateSchedule(id, { enabled, nextRunAt: enabled ? computeNextRunAt({ ...existing, enabled: true }) : null });
      console.log(`${enabled ? 'Resumed' : 'Paused'} ${updated.id} (next ${formatShortTime(updated.nextRunAt)})`);
      return;
    }
    if ((sub === 'del' || sub === 'delete') && rest) {
      store.deleteSchedule(rest.trim());
      console.log(`${C.dim}Deleted schedule ${rest.trim()}${C.reset}`);
      return;
    }
    console.log(`${C.dim}Usage: /schedule [list|add <30m> <prompt>|run <id>|pause <id>|resume <id>|del <id>]${C.reset}`);
  }

  await printBanner();

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: `${C.blue}❯${C.reset} ` });
  const shutdown = () => {
    scheduler.stop();
    if (liveSessionId) realtimeVoiceRelay.closeSession(liveSessionId);
    rl.close();
    console.log(`\n${C.dim}Exited Cursor Hub TUI.${C.reset}`);
  };

  rl.on('close', () => {
    scheduler.stop();
    if (liveSessionId) realtimeVoiceRelay.closeSession(liveSessionId);
  });

  rl.prompt();
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) { rl.prompt(); continue; }

    try {
      if (line === '/quit' || line === '/exit') {
        shutdown();
        break;
      }
      if (line === '/clear') {
        console.clear();
        await printBanner();
        rl.prompt();
        continue;
      }
      if (line === '/help') {
        console.log([
          `${C.bold}Cursor Hub CLI TUI Commands${C.reset}`,
          '  /voice [status|dictate|live|sim <prompt>|mute|interrupt|stop]',
          '  /schedule [list|add <30m> <prompt>|run <id>|pause <id>|resume <id>|del <id>]',
          '  /ui [chat|tui]       Persist default UI preference (Chat UI vs TUI)',
          '  /model <id>          Switch active model',
          '  /mode <agent|plan|ask> Switch execution mode',
          '  /effort <low|medium|high> Switch reasoning effort',
          '  /usage               Show Cursor plan usage pools',
          '  /status              Show git & auth status',
          '  /quit                Exit TUI',
        ].join('\n'));
        rl.prompt();
        continue;
      }
      if (line.startsWith('/voice')) {
        const parts = line.slice(6).trim().split(/\s+/).filter(Boolean);
        await handleVoiceCmd(parts[0], parts.slice(1).join(' '));
        rl.prompt();
        continue;
      }
      if (line.startsWith('/schedule')) {
        const parts = line.slice(9).trim().split(/\s+/).filter(Boolean);
        await handleScheduleCmd(parts[0], parts.slice(1).join(' '));
        rl.prompt();
        continue;
      }
      if (line.startsWith('/ui')) {
        const target = line.slice(3).trim().toLowerCase();
        if (target === 'chat' || target === 'tui') {
          saveConfig({ defaultUi: target });
          console.log(`${C.green}Saved default UI:${C.reset} ${target}. Launch Web Hub with: cursor-hub --hub --ui ${target}`);
        } else {
          console.log(`Current defaultUi: ${loadConfig().defaultUi || 'chat'} (set with /ui chat or /ui tui)`);
        }
        rl.prompt();
        continue;
      }
      if (line.startsWith('/model ')) { model = line.slice(7).trim(); console.log(`Model -> ${model}`); rl.prompt(); continue; }
      if (line.startsWith('/mode ')) { mode = line.slice(6).trim(); console.log(`Mode -> ${mode}`); rl.prompt(); continue; }
      if (line.startsWith('/effort ')) { effort = line.slice(8).trim(); console.log(`Effort -> ${effort}`); rl.prompt(); continue; }
      if (line === '/usage') {
        try {
          const u = await new CursorGrpcClient().getCurrentPeriodUsage();
          console.log(JSON.stringify(u.normalized, null, 2));
        } catch {
          console.log(`${C.amber}[SIMULATED]${C.reset}`, JSON.stringify(getSimulatedUsage().normalized, null, 2));
        }
        rl.prompt();
        continue;
      }
      if (line === '/status') { await printBanner(); rl.prompt(); continue; }
      await runPromptText(line);
    } catch (err) {
      console.log(`${C.red}${redactSensitive(err.message)}${C.reset}`);
    }
    rl.prompt();
  }
}
