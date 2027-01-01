import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from './config.mjs';
import { logger } from './logger.mjs';

const execFileAsync = promisify(execFile);

export const FALLBACK_MODELS = [
  { id: 'auto', label: 'Auto (Cursor Default)', provider: 'cursor', supportsEffort: false, note: 'Routes automatically across available models' },
  { id: 'grok-4.7', label: 'Grok 4.7', provider: 'xai', supportsEffort: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'grok-4.6', label: 'Grok 4.6', provider: 'xai', supportsEffort: true, efforts: ['low', 'medium', 'high'] },
  { id: 'cursor-grok-4.5-high-fast', label: 'Grok 4.5 High Fast', provider: 'xai', supportsEffort: true, efforts: ['medium', 'high'] },
  { id: 'composer-2.5', label: 'Composer 2.5', provider: 'cursor', supportsEffort: false },
  { id: 'composer-2.5-fast', label: 'Composer 2.5 Fast', provider: 'cursor', supportsEffort: false },
  { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5', provider: 'anthropic', supportsEffort: true, efforts: ['low', 'medium', 'high'] },
  { id: 'gpt-5', label: 'GPT-5', provider: 'openai', supportsEffort: true, efforts: ['low', 'medium', 'high'] },
];

/**
 * Determine whether a CLI version string belongs to the unified Grok Build 2.x CLI (`agent-host`).
 * Matches e.g. `grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]` even when invoked via `cursor-agent` symlink.
 */
export function isUnifiedGrokVersion(versionStr = '', binPath = '') {
  const v = String(versionStr || '');
  return /\bgrok\s+2\./i.test(v) || /\[unified\]/i.test(v) || v.startsWith('2.') || path.basename(String(binPath || '')) === 'grok';
}

/**
 * Build CLI arguments verified against Grok 2.0.31 [unified] (`grok help` / `14-headless-mode.md`)
 * AND legacy `cursor-agent` CLI.
 */
export function buildCliArgs({ kind = 'grok-unified', prompt, cwd, model, mode, permission, effort, resumeSessionId }) {
  const isUnified = kind === 'grok-unified';
  const args = ['-p', String(prompt || ''), '--output-format', 'stream-json'];

  if (isUnified) {
    // Verified against grok 2.0.31: --include-partial-messages emits deltas; NO --trust, NO --mode, NO --force
    args.push('--include-partial-messages');
    if (cwd) args.push('--cwd', cwd);
    if (model && model !== 'auto') args.push('--model', model);

    // Map hub mode + permission to grok 2.0.31 --permission-mode / --always-approve
    if (mode === 'plan') {
      args.push('--permission-mode', 'plan');
    } else if (permission === 'force') {
      args.push('--always-approve');
    } else if (mode === 'ask') {
      args.push('--permission-mode', 'default');
    } else if (permission === 'auto-review') {
      args.push('--permission-mode', 'auto');
    } else {
      args.push('--permission-mode', 'default');
    }

    if (effort) args.push('--effort', effort);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
  } else {
    // Legacy cursor-agent CLI
    args.push('--stream-partial-output');
    if (model && model !== 'auto') args.push('--model', model);
    if (mode === 'plan' || mode === 'ask') args.push('--mode', mode);
    if (permission === 'force') args.push('--force');
    else if (permission === 'auto-review') args.push('--auto-review');
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    args.push('--trust');
  }
  return args;
}

/**
 * Parse stdout from `grok models` or legacy `cursor-agent --list-models`,
 * skipping unauthenticated preamble lines like "You are not authenticated." / "Default model:".
 */
export function parseCliModelsOutput(stdout = '') {
  const raw = String(stdout || '');
  if (/not authenticated|not signed in/i.test(raw)) {
    return [];
  }
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  let afterHeader = !raw.includes('Available models:');
  const models = [];
  for (const line of lines) {
    if (/^Available models:/i.test(line)) {
      afterHeader = true;
      continue;
    }
    if (!afterHeader) continue;
    if (/^(─|ID\s|Default model:|You\s)/i.test(line)) continue;
    const cleaned = line.replace(/^\*\s*/, '').trim();
    const m = cleaned.match(/^([A-Za-z0-9._:/-]+)(?:\s*[-–(]\s*(.+?)\)?)?$/);
    if (!m) continue;
    const id = m[1];
    if (id === 'default' && lines.length <= 4) continue;
    models.push({
      id,
      label: m[2] ? `${id} (${m[2].trim()})` : id,
      provider: id.includes('grok') ? 'xai' : id.includes('claude') ? 'anthropic' : id.includes('gpt') ? 'openai' : 'cursor',
      supportsEffort: id.includes('grok') || id.includes('claude') || id.includes('gpt'),
      efforts: ['low', 'medium', 'high'],
    });
  }
  return models;
}

export async function detectCliBinaries() {
  const cfg = loadConfig();
  const candidates = [
    cfg.cliBinOverride,
    'grok',
    'cursor-agent',
    'agent',
    path.join(os.homedir(), '.local', 'bin', 'grok'),
    path.join(os.homedir(), '.local', 'bin', 'cursor-agent'),
    path.join(os.homedir(), '.local', 'bin', 'agent'),
  ].filter(Boolean);

  const found = [];
  const seenPaths = new Set();

  for (const name of candidates) {
    try {
      let binPath = name;
      if (!path.isAbsolute(name)) {
        const { stdout } = await execFileAsync('which', [name], { timeout: 3000 });
        binPath = stdout.trim().split('\n')[0];
      }
      if (!binPath || !fs.existsSync(binPath)) continue;
      const realPath = fs.realpathSync(binPath);
      if (seenPaths.has(realPath)) continue;
      seenPaths.add(realPath);

      let version = 'unknown';
      try {
        const { stdout } = await execFileAsync(binPath, ['--version'], { timeout: 4000 });
        version = stdout.trim().split('\n')[0].slice(0, 100);
      } catch {
        // leave unknown
      }
      const isGrokUnified = isUnifiedGrokVersion(version, binPath);
      found.push({
        name: path.basename(binPath),
        path: binPath,
        realPath,
        version,
        kind: isGrokUnified ? 'grok-unified' : 'cursor-agent',
        supportsAcp: !isGrokUnified,
        supportsAgentStdio: isGrokUnified,
      });
    } catch {
      // not installed
    }
  }
  return found;
}

export async function getPrimaryCli() {
  const list = await detectCliBinaries();
  return list[0] || null;
}

export async function probeCliStatus() {
  const cli = await getPrimaryCli();
  if (!cli) {
    return { available: false, authenticated: false, reason: 'Neither grok nor cursor-agent binary found on PATH' };
  }
  try {
    const args = cli.kind === 'grok-unified' ? ['whoami'] : ['status', '--format', 'json'];
    const { stdout, stderr } = await execFileAsync(cli.path, args, { timeout: 8000 });
    const raw = (stdout || stderr || '').trim();
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { /* plain text */ }
    const envAuthed = Boolean(process.env.CURSOR_API_KEY || process.env.XAI_API_KEY);
    const cliAuthed = envAuthed || (raw.length > 0 && !/not logged in|not signed in|unauthenticated/i.test(raw));
    return { available: true, authenticated: cliAuthed, cli, raw: raw.slice(0, 1000), parsed };
  } catch (err) {
    const envAuthed = Boolean(process.env.CURSOR_API_KEY || process.env.XAI_API_KEY);
    return { available: true, authenticated: envAuthed, cli, error: err.message.slice(0, 300) };
  }
}

export async function listCliModels() {
  const cli = await getPrimaryCli();
  if (!cli) {
    return { source: 'fallback-catalog', models: FALLBACK_MODELS, note: 'CLI not installed; showing documented model catalog' };
  }
  try {
    const args = cli.kind === 'grok-unified' ? ['models'] : ['--list-models'];
    const { stdout } = await execFileAsync(cli.path, args, { timeout: 10_000 });
    const models = parseCliModelsOutput(stdout);
    if (models.length > 0) {
      return { source: `cli:${cli.name}`, models };
    }
  } catch (err) {
    logger.warn('cli', 'Model probe failed; using fallback catalog', { error: err.message });
  }
  return { source: 'fallback-catalog', models: FALLBACK_MODELS };
}

/**
 * Parse a single JSONL line from `grok -p --output-format stream-json` or `cursor-agent -p --output-format stream-json`.
 * Guards against Cursor's print-mode fabricated AskQuestion consent bug (tiann/hapi#784).
 */
export function parseStreamJsonEvent(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return { type: 'raw', text: line };
  }

  // Intercept fabricated print-mode AskQuestion skip
  const str = JSON.stringify(obj);
  if (str.includes('Questions skipped by the user, continue with the information you already have')) {
    return {
      type: 'tool_result',
      toolName: 'AskQuestion',
      isError: true,
      errorCode: 'no_input_surface',
      output: 'Print mode cannot show interactive questions. Ask in plain text and reply with --resume.',
      raw: obj,
    };
  }

  if (obj.type === 'system' && obj.subtype === 'init') {
    return { type: 'session_init', sessionId: obj.session_id || obj.sessionId || null, model: obj.model || null, raw: obj };
  }
  if (obj.type === 'assistant') {
    const content = obj.message?.content;
    if (Array.isArray(content)) {
      const textParts = content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const thinkingParts = content.filter((b) => b.type === 'thinking').map((b) => b.thinking).join('');
      return { type: 'assistant', text: textParts, thinking: thinkingParts || null, raw: obj };
    }
    return { type: 'assistant', text: typeof obj.text === 'string' ? obj.text : String(content || ''), raw: obj };
  }
  if (obj.type === 'tool_call') {
    const call = obj.tool_call || obj;
    return {
      type: 'tool_call',
      id: obj.call_id || call.id || null,
      subtype: obj.subtype || 'started',
      toolName: call.name || Object.keys(call)[0] || 'tool',
      args: call.args || call.input || call,
      output: call.result || obj.result || null,
      raw: obj,
    };
  }
  if (obj.type === 'result') {
    return {
      type: 'result',
      sessionId: obj.session_id || obj.sessionId || null,
      text: obj.result || obj.text || '',
      isError: Boolean(obj.is_error),
      durationMs: obj.duration_ms || null,
      usage: obj.usage || null,
      raw: obj,
    };
  }
  if (obj.type === 'thinking') {
    return { type: 'thinking', text: obj.text || obj.thinking || '', raw: obj };
  }
  return { type: obj.type || 'event', raw: obj };
}

/**
 * Spawn `grok` (2.0.31 unified) or legacy `cursor-agent` in headless stream-json mode.
 */
export async function runCliPrompt({ prompt, cwd, model, mode, permission, effort, resumeSessionId, apiKey, signal }, onEvent) {
  const cli = await getPrimaryCli();
  if (!cli) {
    throw new Error('No Cursor / Grok Build CLI binary found');
  }
  const args = buildCliArgs({
    kind: cli.kind,
    prompt,
    cwd,
    model,
    mode,
    permission,
    effort,
    resumeSessionId,
  });

  const env = { ...process.env };
  if (apiKey) env.CURSOR_API_KEY = apiKey;

  logger.info('cli', `Spawning ${cli.name} (${cli.kind})`, { cwd, model, mode, resume: Boolean(resumeSessionId) });

  return new Promise((resolve, reject) => {
    const child = spawn(cli.path, args, {
      cwd: cwd || process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (signal) {
      signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    }

    let stdoutBuf = '';
    let stderrBuf = '';
    let sessionId = resumeSessionId || null;

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const evt = parseStreamJsonEvent(line);
        if (evt.sessionId) sessionId = evt.sessionId;
        onEvent(evt);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (stdoutBuf.trim()) {
        const evt = parseStreamJsonEvent(stdoutBuf.trim());
        if (evt.sessionId) sessionId = evt.sessionId;
        onEvent(evt);
      }
      if (code === 0) {
        resolve({ exitCode: code, sessionId });
      } else {
        reject(new Error(`${cli.name} exited with code ${code}: ${(stderrBuf || stdoutBuf).slice(0, 320)}`));
      }
    });
  });
}

/**
 * Probe stdio / ACP protocol support.
 * Unified Grok 2.0.31 exposes `grok agent stdio` and `grok agent serve` (no legacy `acp` subcommand).
 */
export async function probeAcpSupport() {
  const cli = await getPrimaryCli();
  if (!cli) return { available: false, reason: 'CLI not installed' };
  if (cli.kind === 'grok-unified') {
    return { available: true, protocol: 'grok-agent-stdio', command: `${cli.name} agent stdio`, serveCommand: `${cli.name} agent serve`, path: cli.path };
  }
  return { available: true, protocol: 'acp', command: `${cli.name} acp`, path: cli.path };
}
