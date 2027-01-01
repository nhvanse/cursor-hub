import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULT_API_BASE, DEFAULT_AUTH_CLIENT_ID, loadConfig, maskSecret, safeReadJson } from './config.mjs';
import { logger } from './logger.mjs';

const execFileAsync = promisify(execFile);

export const KEYCHAIN_SERVICES = {
  accessToken: 'cursor-access-token',
  refreshToken: 'cursor-refresh-token',
  apiKey: 'cursor-api-key',
  account: 'cursor-user',
  safeStorageService: 'Cursor Safe Storage',
  // CodexBar #4880: Electron apps store "<App Name> Key" on newer builds, legacy uses "<App Name>"
  safeStorageAccounts: ['Cursor Key', 'Cursor'],
};

export const SAFE_STORAGE_PREFIX = 'cursor-safe-storage:v1:';
const CHROME_SALT = 'saltysalt';
const CHROME_IV = Buffer.alloc(16, 0x20); // 16 ASCII spaces

/**
 * Derive AES-128-CBC key matching Electron/Chromium safeStorage v10.
 * macOS Keychain uses 1003 PBKDF2-HMAC-SHA1 iterations; Linux libsecret uses 1.
 */
export function deriveSafeStorageKey(password, platform = process.platform) {
  const iterations = platform === 'darwin' ? 1003 : 1;
  return crypto.pbkdf2Sync(String(password), CHROME_SALT, iterations, 16, 'sha1');
}

/**
 * Decrypt a Cursor 3.27+ / 3.31+ `cursor-safe-storage:v1:<base64>` blob.
 * Supports test-time injection of password + platform so unit tests can round-trip on Linux.
 */
export function decryptCursorSafeStorage(encryptedValue, password, platform = process.platform) {
  if (!encryptedValue || typeof encryptedValue !== 'string') {
    throw new Error('Empty safe-storage value');
  }
  if (!encryptedValue.startsWith(SAFE_STORAGE_PREFIX)) {
    return encryptedValue;
  }
  if (!password) {
    throw new Error('Missing Cursor Safe Storage Keychain password');
  }
  const b64 = encryptedValue.slice(SAFE_STORAGE_PREFIX.length);
  const raw = Buffer.from(b64, 'base64');
  if (raw.length < 4) {
    throw new Error('Encrypted safe-storage payload too short');
  }
  const tag = raw.subarray(0, 3).toString('ascii');
  if (tag !== 'v10' && tag !== 'v11') {
    throw new Error(`Unsupported safe-storage tag: ${tag}`);
  }
  const ciphertext = raw.subarray(3);
  const key = deriveSafeStorageKey(password, platform);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, CHROME_IV);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Helper used in unit tests (and local diagnostics) to encrypt in Electron safeStorage v10 format.
 */
export function encryptCursorSafeStorage(plaintext, password, platform = process.platform, tag = 'v10') {
  const key = deriveSafeStorageKey(password, platform);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, CHROME_IV);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const payload = Buffer.concat([Buffer.from(tag, 'ascii'), ct]);
  return `${SAFE_STORAGE_PREFIX}${payload.toString('base64')}`;
}

export function normalizeCursorToken(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith(SAFE_STORAGE_PREFIX)) return trimmed;
  // WorkOS session tokens sometimes come as "<userId>::<jwt>"
  if (trimmed.includes('::')) {
    return trimmed.split('::').slice(1).join('::').trim();
  }
  return trimmed;
}

export function decodeJwtClaims(token) {
  const jwt = normalizeCursorToken(token);
  if (!jwt || jwt.startsWith(SAFE_STORAGE_PREFIX)) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
    const claims = JSON.parse(payload);
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      sub: claims.sub || null,
      email: claims.email || null,
      exp: typeof claims.exp === 'number' ? claims.exp : null,
      iat: typeof claims.iat === 'number' ? claims.iat : null,
      isExpired: typeof claims.exp === 'number' ? claims.exp <= nowSec : false,
      expiresInSec: typeof claims.exp === 'number' ? claims.exp - nowSec : null,
      issuer: claims.iss || null,
      audience: claims.aud || null,
    };
  } catch {
    return null;
  }
}

export function getCursorStateDbCandidates(platform = process.platform) {
  const home = os.homedir();
  if (platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
      path.join(home, 'Library', 'Application Support', 'Grok Build', 'User', 'globalStorage', 'state.vscdb'),
    ];
  }
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb')];
  }
  return [
    path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
    path.join(home, '.config', 'cursor', 'User', 'globalStorage', 'state.vscdb'),
    path.join(home, '.config', 'Grok Build', 'User', 'globalStorage', 'state.vscdb'),
  ];
}

export function findCursorStateDb(customPath = null) {
  if (customPath && fs.existsSync(customPath)) return customPath;
  for (const candidate of getCursorStateDbCandidates()) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export async function readMacKeychainItem(service, account = null) {
  if (process.platform !== 'darwin') {
    return { found: false, reason: 'not-darwin', value: null };
  }
  const args = ['find-generic-password', '-s', service];
  if (account) args.push('-a', account);
  args.push('-w');
  try {
    const { stdout } = await execFileAsync('security', args, {
      timeout: 8000,
      maxBuffer: 256 * 1024,
    });
    const value = stdout.trim();
    return value ? { found: true, value, account } : { found: false, reason: 'empty', value: null };
  } catch (err) {
    const msg = String(err.stderr || err.message || '');
    if (msg.includes('could not be found')) {
      return { found: false, reason: 'not-found', value: null };
    }
    if (msg.includes('User interaction is not allowed') || msg.includes('denied')) {
      return { found: false, reason: 'access-denied', value: null, error: 'Keychain access denied or locked' };
    }
    return { found: false, reason: 'error', value: null, error: msg.slice(0, 200) };
  }
}

export async function checkMacKeychainPresence(service, account = null) {
  if (process.platform !== 'darwin') return { present: false, reason: 'not-darwin' };
  const args = ['find-generic-password', '-s', service];
  if (account) args.push('-a', account);
  try {
    const { stdout } = await execFileAsync('security', args, { timeout: 4000, maxBuffer: 64 * 1024 });
    const acctMatch = stdout.match(/"acct"<blob>="([^"]+)"/);
    return { present: true, account: acctMatch ? acctMatch[1] : account };
  } catch {
    return { present: false, reason: 'not-found' };
  }
}

async function readSafeStorageKeyMac() {
  for (const account of KEYCHAIN_SERVICES.safeStorageAccounts) {
    const res = await readMacKeychainItem(KEYCHAIN_SERVICES.safeStorageService, account);
    if (res.found) return { ...res, account };
    if (res.reason === 'access-denied') return res;
  }
  // Fallback: service-only lookup for unusual Electron app account names
  return readMacKeychainItem(KEYCHAIN_SERVICES.safeStorageService, null);
}

async function readSafeStorageKeyLinux() {
  const candidates = [
    ['xdg:schema', 'chrome_libsecret_os_crypt_password_v2', 'application', 'Cursor'],
    ['application', 'Cursor'],
    ['application', 'cursor'],
  ];
  for (const args of candidates) {
    try {
      const { stdout } = await execFileAsync('secret-tool', ['lookup', ...args], { timeout: 4000 });
      const val = stdout.trim();
      if (val) return { found: true, value: val, account: 'libsecret' };
    } catch {
      // continue trying
    }
  }
  return { found: false, reason: 'libsecret-unavailable', value: null };
}

export async function readStateDbItems(dbPath, keys) {
  if (!dbPath || !fs.existsSync(dbPath)) return {};
  const escapedKeys = keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(',');
  const sql = `SELECT key, value FROM ItemTable WHERE key IN (${escapedKeys});`;

  // Prefer python3 sqlite3 for WAL-safe read-only query without locking issues
  try {
    const pyScript = [
      'import json, sqlite3, sys',
      'db, keys_json = sys.argv[1], sys.argv[2]',
      'keys = json.loads(keys_json)',
      'conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3.0)',
      'cur = conn.cursor()',
      'ph = ",".join("?" for _ in keys)',
      'cur.execute(f"SELECT key, value FROM ItemTable WHERE key IN ({ph})", keys)',
      'out = {}',
      'for k, v in cur.fetchall():',
      '    out[k] = v.decode("utf-8", "ignore") if isinstance(v, bytes) else v',
      'conn.close()',
      'print(json.dumps(out))',
    ].join('\n');
    const { stdout } = await execFileAsync('python3', ['-c', pyScript, dbPath, JSON.stringify(keys)], {
      timeout: 5000,
      maxBuffer: 512 * 1024,
    });
    return JSON.parse(stdout || '{}');
  } catch {
    // Fallback to sqlite3 CLI
    try {
      const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
        timeout: 5000,
        maxBuffer: 512 * 1024,
      });
      const rows = JSON.parse(stdout || '[]');
      const map = {};
      for (const r of rows) map[r.key] = r.value;
      return map;
    } catch {
      return {};
    }
  }
}

export async function readCursorMachineId(customDbPath = null) {
  const dbPath = findCursorStateDb(customDbPath);
  if (!dbPath) return null;
  const items = await readStateDbItems(dbPath, ['storage.serviceMachineId']);
  return items['storage.serviceMachineId'] || null;
}

export function getAuthJsonPath() {
  return process.env.CURSOR_AUTH_FILE || path.join(os.homedir(), '.cursor', 'auth.json');
}

export function readAuthJson() {
  const filePath = getAuthJsonPath();
  if (!fs.existsSync(filePath)) return null;
  const data = safeReadJson(filePath, null);
  if (!data || typeof data !== 'object') return null;
  const accessToken = data.accessToken || data.access_token || data.token || null;
  const refreshToken = data.refreshToken || data.refresh_token || null;
  const apiKey = data.apiKey || data.api_key || null;
  if (!accessToken && !apiKey) return null;
  return { filePath, accessToken, refreshToken, apiKey, email: data.email || null };
}

/**
 * Resolve Cursor / Grok Build credentials across all official & desktop sources.
 * Priority:
 *  1. CURSOR_API_KEY env var
 *  2. macOS Keychain cursor-agent items (cursor-access-token / cursor-refresh-token / cursor-api-key, acct: cursor-user)
 *  3. ~/.cursor/auth.json
 *  4. Cursor.app state.vscdb (decrypts cursor-safe-storage:v1:* when allowed & key found)
 */
export async function resolveAuthCredentials(options = {}) {
  const cfg = loadConfig();
  const allowPrompt = options.allowKeychainPrompt ?? cfg.keychainPromptConsent ?? false;
  const allowSafeDecrypt = options.allowSafeStorageDecrypt ?? cfg.allowSafeStorageDecrypt ?? false;
  const sources = [];

  // 1. Environment variable
  if (process.env.CURSOR_API_KEY) {
    const val = process.env.CURSOR_API_KEY.trim();
    sources.push({
      id: 'env',
      label: 'CURSOR_API_KEY env var',
      available: true,
      kind: 'api_key',
      masked: maskSecret(val),
    });
    return {
      authenticated: true,
      source: 'env',
      sourceLabel: 'CURSOR_API_KEY environment variable',
      kind: 'api_key',
      accessToken: val,
      refreshToken: null,
      apiKey: val,
      email: null,
      claims: decodeJwtClaims(val),
      machineId: await readCursorMachineId(options.stateDbPath),
      sources,
    };
  }
  sources.push({ id: 'env', label: 'CURSOR_API_KEY env var', available: false, reason: 'not set' });

  // 2. macOS Keychain (cursor-agent / Grok Build CLI)
  let keychainResult = null;
  if (process.platform === 'darwin') {
    const accessPresence = await checkMacKeychainPresence(KEYCHAIN_SERVICES.accessToken, KEYCHAIN_SERVICES.account);
    const apiKeyPresence = await checkMacKeychainPresence(KEYCHAIN_SERVICES.apiKey, KEYCHAIN_SERVICES.account);
    const refreshPresence = await checkMacKeychainPresence(KEYCHAIN_SERVICES.refreshToken, KEYCHAIN_SERVICES.account);

    if (accessPresence.present || apiKeyPresence.present) {
      if (allowPrompt || options.readKeychain) {
        const at = accessPresence.present
          ? await readMacKeychainItem(KEYCHAIN_SERVICES.accessToken, KEYCHAIN_SERVICES.account)
          : { found: false };
        const rt = refreshPresence.present
          ? await readMacKeychainItem(KEYCHAIN_SERVICES.refreshToken, KEYCHAIN_SERVICES.account)
          : { found: false };
        const ak = apiKeyPresence.present
          ? await readMacKeychainItem(KEYCHAIN_SERVICES.apiKey, KEYCHAIN_SERVICES.account)
          : { found: false };

        if (at.found || ak.found) {
          const token = normalizeCursorToken(at.value || ak.value);
          keychainResult = {
            authenticated: true,
            source: 'macos-keychain-cli',
            sourceLabel: `macOS Keychain (${at.found ? KEYCHAIN_SERVICES.accessToken : KEYCHAIN_SERVICES.apiKey} / ${KEYCHAIN_SERVICES.account})`,
            kind: at.found ? 'jwt' : 'api_key',
            accessToken: token,
            refreshToken: rt.found ? normalizeCursorToken(rt.value) : null,
            apiKey: ak.found ? ak.value : null,
            email: decodeJwtClaims(token)?.email || null,
            claims: decodeJwtClaims(token),
          };
          sources.push({
            id: 'macos-keychain-cli',
            label: `macOS Keychain (${KEYCHAIN_SERVICES.accessToken})`,
            available: true,
            kind: keychainResult.kind,
            account: KEYCHAIN_SERVICES.account,
            hasRefreshToken: rt.found,
            masked: maskSecret(token),
          });
        } else {
          sources.push({
            id: 'macos-keychain-cli',
            label: `macOS Keychain (${KEYCHAIN_SERVICES.accessToken})`,
            available: false,
            present: true,
            reason: at.reason || ak.reason || 'access-denied',
            error: at.error || ak.error || null,
          });
        }
      } else {
        sources.push({
          id: 'macos-keychain-cli',
          label: `macOS Keychain (${KEYCHAIN_SERVICES.accessToken})`,
          available: false,
          present: true,
          consentRequired: true,
          account: KEYCHAIN_SERVICES.account,
          reason: 'Keychain item found; enable Keychain access consent in Settings to read without unexpected prompts',
        });
      }
    } else {
      sources.push({
        id: 'macos-keychain-cli',
        label: `macOS Keychain (${KEYCHAIN_SERVICES.accessToken})`,
        available: false,
        reason: 'not found in login keychain',
      });
    }
  } else {
    sources.push({
      id: 'macos-keychain-cli',
      label: `macOS Keychain (${KEYCHAIN_SERVICES.accessToken})`,
      available: false,
      reason: `running on ${process.platform} (native macOS Keychain uses security find-generic-password on darwin)`,
    });
  }

  if (keychainResult) {
    return {
      ...keychainResult,
      machineId: await readCursorMachineId(options.stateDbPath),
      sources,
    };
  }

  // 3. ~/.cursor/auth.json
  const fileAuth = readAuthJson();
  if (fileAuth) {
    const token = normalizeCursorToken(fileAuth.accessToken || fileAuth.apiKey);
    sources.push({
      id: 'auth-json',
      label: fileAuth.filePath,
      available: true,
      kind: fileAuth.accessToken ? 'jwt' : 'api_key',
      hasRefreshToken: Boolean(fileAuth.refreshToken),
      masked: maskSecret(token),
    });
    return {
      authenticated: true,
      source: 'auth-json',
      sourceLabel: `~/.cursor/auth.json`,
      kind: fileAuth.accessToken ? 'jwt' : 'api_key',
      accessToken: token,
      refreshToken: fileAuth.refreshToken ? normalizeCursorToken(fileAuth.refreshToken) : null,
      apiKey: fileAuth.apiKey || null,
      email: fileAuth.email || decodeJwtClaims(token)?.email || null,
      claims: decodeJwtClaims(token),
      machineId: await readCursorMachineId(options.stateDbPath),
      sources,
    };
  }
  sources.push({ id: 'auth-json', label: getAuthJsonPath(), available: false, reason: 'file not found' });

  // 4. Cursor.app state.vscdb (+ optional Cursor Safe Storage decryption)
  const dbPath = findCursorStateDb(options.stateDbPath);
  if (dbPath) {
    const items = await readStateDbItems(dbPath, [
      'cursorAuth/accessToken',
      'cursorAuth/refreshToken',
      'cursorAuth/cachedEmail',
      'cursorAuth/stripeMembershipType',
      'storage.serviceMachineId',
    ]);
    const rawAccess = items['cursorAuth/accessToken'] || '';
    const rawRefresh = items['cursorAuth/refreshToken'] || '';
    const isEncrypted = rawAccess.startsWith(SAFE_STORAGE_PREFIX);

    if (rawAccess && !isEncrypted) {
      const token = normalizeCursorToken(rawAccess);
      sources.push({
        id: 'cursor-state-vscdb',
        label: `Cursor state.vscdb`,
        path: dbPath,
        available: true,
        encrypted: false,
        masked: maskSecret(token),
      });
      return {
        authenticated: true,
        source: 'cursor-state-vscdb',
        sourceLabel: 'Cursor.app state.vscdb (plaintext)',
        kind: 'jwt',
        accessToken: token,
        refreshToken: rawRefresh ? normalizeCursorToken(rawRefresh) : null,
        apiKey: null,
        email: items['cursorAuth/cachedEmail'] || decodeJwtClaims(token)?.email || null,
        planHint: items['cursorAuth/stripeMembershipType'] || null,
        claims: decodeJwtClaims(token),
        machineId: items['storage.serviceMachineId'] || null,
        sources,
      };
    }

    if (rawAccess && isEncrypted) {
      if (allowSafeDecrypt || options.decryptSafeStorage) {
        const keyRes = process.platform === 'darwin'
          ? await readSafeStorageKeyMac()
          : await readSafeStorageKeyLinux();
        if (keyRes.found) {
          try {
            const decAccess = normalizeCursorToken(decryptCursorSafeStorage(rawAccess, keyRes.value));
            const decRefresh = rawRefresh
              ? normalizeCursorToken(decryptCursorSafeStorage(rawRefresh, keyRes.value))
              : null;
            sources.push({
              id: 'cursor-safe-storage',
              label: `Cursor.app Safe Storage (${keyRes.account})`,
              path: dbPath,
              available: true,
              encrypted: true,
              decrypted: true,
              masked: maskSecret(decAccess),
            });
            return {
              authenticated: true,
              source: 'cursor-safe-storage',
              sourceLabel: `Cursor.app state.vscdb (decrypted via ${keyRes.account})`,
              kind: 'jwt',
              accessToken: decAccess,
              refreshToken: decRefresh,
              apiKey: null,
              email: items['cursorAuth/cachedEmail'] || decodeJwtClaims(decAccess)?.email || null,
              planHint: items['cursorAuth/stripeMembershipType'] || null,
              claims: decodeJwtClaims(decAccess),
              machineId: items['storage.serviceMachineId'] || null,
              sources,
            };
          } catch (err) {
            sources.push({
              id: 'cursor-safe-storage',
              label: 'Cursor.app Safe Storage',
              path: dbPath,
              available: false,
              encrypted: true,
              reason: 'decrypt-failed',
              error: err.message,
            });
          }
        } else {
          sources.push({
            id: 'cursor-safe-storage',
            label: 'Cursor.app Safe Storage',
            path: dbPath,
            available: false,
            encrypted: true,
            reason: keyRes.reason,
            error: keyRes.error || null,
          });
        }
      } else {
        sources.push({
          id: 'cursor-safe-storage',
          label: 'Cursor.app Safe Storage',
          path: dbPath,
          available: false,
          encrypted: true,
          consentRequired: true,
          reason: 'Encrypted cursor-safe-storage:v1 token found; allow Safe Storage Keychain decryption in Settings',
        });
      }
    } else {
      sources.push({ id: 'cursor-state-vscdb', label: dbPath, available: false, reason: 'no accessToken row' });
    }
  } else {
    sources.push({ id: 'cursor-state-vscdb', label: 'Cursor state.vscdb', available: false, reason: 'database not found' });
  }

  return {
    authenticated: false,
    source: 'none',
    sourceLabel: 'No credentials loaded',
    kind: null,
    accessToken: null,
    refreshToken: null,
    apiKey: null,
    email: null,
    claims: null,
    machineId: null,
    sources,
  };
}

/**
 * Redacted auth status safe for returning to the browser UI and logs.
 */
export async function getPublicAuthStatus(options = {}) {
  const auth = await resolveAuthCredentials(options);
  return {
    authenticated: auth.authenticated,
    platform: process.platform,
    source: auth.source,
    sourceLabel: auth.sourceLabel,
    kind: auth.kind,
    email: auth.email || null,
    planHint: auth.planHint || null,
    hasRefreshToken: Boolean(auth.refreshToken),
    hasMachineId: Boolean(auth.machineId),
    tokenPreview: auth.accessToken ? maskSecret(auth.accessToken) : null,
    claims: auth.claims || null,
    sources: auth.sources,
    keychainCommands: {
      readAccessToken: `security find-generic-password -s "${KEYCHAIN_SERVICES.accessToken}" -a "${KEYCHAIN_SERVICES.account}" -w`,
      readSafeStorageKey: `security find-generic-password -s "${KEYCHAIN_SERVICES.safeStorageService}" -a "Cursor Key" -w`,
      storeApiKey: `security add-generic-password -U -s "${KEYCHAIN_SERVICES.apiKey}" -a "${KEYCHAIN_SERVICES.account}" -w`,
      deleteCliLogin: `security delete-generic-password -s "${KEYCHAIN_SERVICES.accessToken}" -a "${KEYCHAIN_SERVICES.account}" && security delete-generic-password -s "${KEYCHAIN_SERVICES.refreshToken}" -a "${KEYCHAIN_SERVICES.account}"`,
    },
  };
}

/**
 * Refresh OAuth access token via Cursor's /oauth/token endpoint.
 */
export async function refreshOAuthToken(refreshToken, opts = {}) {
  const baseUrl = (opts.apiBaseUrl || loadConfig().apiBaseUrl || DEFAULT_API_BASE).replace(/\/$/, '');
  const clientId = opts.authClientId || loadConfig().authClientId || DEFAULT_AUTH_CLIENT_ID;
  if (!refreshToken) {
    throw new Error('No refresh_token available');
  }
  const res = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OAuth token refresh failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  logger.info('auth', 'Refreshed Cursor OAuth token');
  return {
    accessToken: data.access_token || data.accessToken || null,
    refreshToken: data.refresh_token || data.refreshToken || refreshToken,
    expiresIn: data.expires_in || null,
  };
}
