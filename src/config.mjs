import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const APP_NAME = 'Cursor Hub (Grok Build)';
export const APP_VERSION = '1.0.0';
export const DEFAULT_HUB_PORT = 4400;
export const DEFAULT_API_BASE = 'https://api2.cursor.sh';
export const DEFAULT_AGENT_API_BASE = 'https://agent.api5.cursor.sh';
export const DEFAULT_NON_PRIVACY_AGENT_API_BASE = 'https://agentn.api5.cursor.sh';
export const DEFAULT_CLIENT_VERSION = '3.32.4';
export const DEFAULT_AUTH_CLIENT_ID = 'KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB';

export function getHubHome() {
  return process.env.CURSOR_HUB_HOME || path.join(os.homedir(), '.cursor-hub');
}

export function getPaths() {
  const home = getHubHome();
  return {
    home,
    config: path.join(home, 'config.json'),
    state: path.join(home, 'state.json'),
    log: process.env.CURSOR_HUB_LOG_FILE || path.join(home, 'cursor-hub.log'),
    dataDir: path.join(home, 'data'),
    threadsDir: path.join(home, 'data', 'threads'),
    artifactsDir: path.join(home, 'data', 'artifacts'),
    schedulesFile: path.join(home, 'data', 'schedules.json'),
    backupDir: path.join(home, 'backups'),
  };
}

export function ensureDir(dirPath, mode = 0o700) {
  fs.mkdirSync(dirPath, { recursive: true, mode });
}

export function atomicWriteFile(filePath, content, mode = 0o600) {
  ensureDir(path.dirname(filePath), 0o700);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, { mode });
  fs.chmodSync(tmpPath, mode);
  fs.renameSync(tmpPath, filePath);
}

export function atomicWriteJson(filePath, data, mode = 0o600) {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2) + '\n', mode);
}

export function safeReadJson(filePath, fallback = null) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function validatePort(port, { allowEphemeral = false } = {}) {
  const n = Number(port);
  if (allowEphemeral && n === 0) return 0;
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    return DEFAULT_HUB_PORT;
  }
  return n;
}

export function normalizeDir(dirPath) {
  if (!dirPath) return '';
  let expanded = dirPath;
  if (expanded.startsWith('~/')) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  } else if (expanded === '~') {
    expanded = os.homedir();
  }
  return path.resolve(expanded);
}

export function dedupDirs(dirs) {
  const seen = new Set();
  const out = [];
  for (const d of dirs || []) {
    const norm = normalizeDir(d);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export function defaultConfig() {
  return {
    port: DEFAULT_HUB_PORT,
    dirs: [],
    ignoredDirs: [],
    activeWorkspace: process.cwd(),
    backend: 'auto', // auto | cli | acp | grpc | sdk | sim
    defaultModel: 'auto',
    defaultMode: 'agent', // agent | plan | ask
    defaultPermission: 'auto-review', // ask | auto-review | force
    defaultEffort: 'high',
    defaultUi: 'chat', // chat | tui
    theme: 'dark', // dark | light | auto
    showQuotaIndicator: true,
    autoAdoptOnIdle: false,
    pollIntervalSec: 15,
    ghostMode: false,
    apiBaseUrl: process.env.CURSOR_BACKEND_URL || DEFAULT_API_BASE,
    clientVersion: process.env.CURSOR_CLIENT_VERSION || DEFAULT_CLIENT_VERSION,
    authClientId: process.env.CURSOR_AUTH_CLIENT_ID || DEFAULT_AUTH_CLIENT_ID,
    keychainPromptConsent: false,
    allowSafeStorageDecrypt: false,
    cliBinOverride: process.env.CURSOR_CLI_BIN || '',
    sdkBridgeBinOverride: process.env.CURSOR_SDK_BRIDGE_BIN || '',
    remoteControlEnabled: false,
    remoteControlComputerName: os.hostname(),
    overviewSections: {
      subagents: true,
      tasks: true,
      goals: true,
      artifacts: true,
      workflows: true,
      modifiedFiles: false,
      uploads: false,
    },
    conversationWidth: 'comfortable', // comfortable | wide
    notificationsEnabled: true,
    voiceLang: 'en-US',
    voiceBackend: 'auto', // auto | cursor-grpc | browser
    voiceId: 'ara',
    voiceIdleSeconds: 600,
    voiceName: '',
    voiceRate: 1.0,
    voiceVolume: 0.9,
    voiceSpokenReplies: true,
    voiceApprovals: true,
  };
}

export function loadConfig() {
  const paths = getPaths();
  ensureDir(paths.home, 0o700);
  const stored = safeReadJson(paths.config, {});
  const defaults = defaultConfig();
  const merged = {
    ...defaults,
    ...(stored || {}),
    overviewSections: {
      ...defaults.overviewSections,
      ...((stored && stored.overviewSections) || {}),
    },
  };
  merged.port = validatePort(merged.port);
  merged.dirs = dedupDirs(merged.dirs);
  merged.ignoredDirs = dedupDirs(merged.ignoredDirs);
  if (merged.activeWorkspace) {
    merged.activeWorkspace = normalizeDir(merged.activeWorkspace);
  }
  return merged;
}

export function saveConfig(partial) {
  const paths = getPaths();
  const current = loadConfig();
  const next = {
    ...current,
    ...(partial || {}),
    overviewSections: {
      ...current.overviewSections,
      ...((partial && partial.overviewSections) || {}),
    },
  };
  next.port = validatePort(next.port);
  next.dirs = dedupDirs(next.dirs);
  next.ignoredDirs = dedupDirs(next.ignoredDirs);
  if (next.activeWorkspace) {
    next.activeWorkspace = normalizeDir(next.activeWorkspace);
  }
  atomicWriteJson(paths.config, next, 0o600);
  return next;
}

export function redactSensitive(input) {
  if (input == null) return '';
  let str = typeof input === 'string' ? input : JSON.stringify(input);
  // URL hash bootstrap token
  str = str.replace(/(#t=)[A-Za-z0-9._~-]+/gi, '$1[REDACTED]');
  // Bearer tokens & JWTs
  str = str.replace(/(Bearer\s+)[A-Za-z0-9._~:/+-]+=*/gi, '$1[REDACTED]');
  str = str.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT_REDACTED]');
  // Cursor API keys
  str = str.replace(/\b(crsr|key)_[A-Za-z0-9_-]{12,}\b/g, '$1_[REDACTED]');
  // CLI csrf_token flags & headers
  str = str.replace(/(--csrf[_-]token[=\s]+)[^\s"']+/gi, '$1[REDACTED]');
  str = str.replace(/((?:x-codeium-csrf-token|x-antigravity-csrf-token|x-cursor-auth|authorization)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[REDACTED]');
  // xAI Realtime Voice subprotocol secret
  str = str.replace(/(xai-client-secret\.)[A-Za-z0-9._~-]+/gi, '$1[REDACTED]');
  // JSON secret fields
  str = str.replace(/("(?:accessToken|refreshToken|access_token|refresh_token|apiKey|api_key|authToken|clientSecret|client_secret|token|password|secret)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2');
  return str;
}

export function maskSecret(token) {
  if (!token || typeof token !== 'string') return '';
  const clean = token.includes('::') ? token.split('::').slice(1).join('::') : token;
  if (clean.length <= 12) return '***';
  return `${clean.slice(0, 6)}…${clean.slice(-4)} (${clean.length} chars)`;
}
