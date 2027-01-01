import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from './config.mjs';
import { logger } from './logger.mjs';

const execFileAsync = promisify(execFile);

export const SDK_BRIDGE_SERVICES = {
  ping: '/sdk.v1.SdkBridgeControlService/Ping',
  getVersion: '/sdk.v1.SdkBridgeControlService/GetVersion',
  shutdown: '/sdk.v1.SdkBridgeControlService/Shutdown',
  me: '/sdk.v1.SdkCursorService/Me',
  listModels: '/sdk.v1.SdkCursorService/ListModels',
  listRepositories: '/sdk.v1.SdkCursorService/ListRepositories',
  createAgent: '/sdk.v1.SdkAgentService/CreateAgent',
  send: '/sdk.v1.SdkAgentService/Send',
  listAgents: '/sdk.v1.SdkAgentService/ListAgents',
  cancelRun: '/sdk.v1.SdkAgentService/CancelRun',
};

export const READY_LINE_PREFIX = 'cursor-sdk-bridge ready ';

export function parseBridgeReadyLine(line) {
  if (!line || !line.startsWith(READY_LINE_PREFIX)) return null;
  const payload = JSON.parse(line.slice(READY_LINE_PREFIX.length));
  if (payload.schemaVersion !== 1) {
    throw new Error(`Unsupported bridge schemaVersion: ${payload.schemaVersion}`);
  }
  if (payload.transport !== 'tcp' || payload.protocol !== 'connect') {
    throw new Error(`Unsupported bridge transport/protocol: ${payload.transport}/${payload.protocol}`);
  }
  const url = payload.url || (payload.host.includes(':') ? `http://[${payload.host}]:${payload.port}` : `http://${payload.host}:${payload.port}`);
  return { ...payload, url };
}

export async function detectSdkBridgeBinary() {
  const cfg = loadConfig();
  const candidates = [cfg.sdkBridgeBinOverride, 'cursor-sdk-bridge'].filter(Boolean);
  for (const name of candidates) {
    try {
      let binPath = name;
      if (!name.includes('/')) {
        const { stdout } = await execFileAsync('which', [name], { timeout: 3000 });
        binPath = stdout.trim().split('\n')[0];
      }
      if (binPath && fs.existsSync(binPath)) {
        return { available: true, path: binPath };
      }
    } catch {
      // continue
    }
  }
  return { available: false, reason: 'cursor-sdk-bridge binary not found on PATH' };
}

export class SdkBridgeManager {
  constructor() {
    this.proc = null;
    this.info = null;
    this.authToken = null;
  }

  async ensureStarted(workspaceRef, apiKey = null) {
    if (this.proc && this.info && !this.proc.killed) {
      return this.info;
    }
    const found = await detectSdkBridgeBinary();
    if (!found.available) {
      throw new Error(found.reason);
    }

    const env = { ...process.env };
    if (apiKey) env.CURSOR_API_KEY = apiKey;

    return new Promise((resolve, reject) => {
      const child = spawn(found.path, ['--workspace', workspaceRef || process.cwd()], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.proc = child;
      let errBuf = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error('Timed out waiting for cursor-sdk-bridge ready line'));
      }, 10_000);

      child.stderr.on('data', (chunk) => {
        errBuf += chunk.toString('utf8');
        const lines = errBuf.split('\n');
        errBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith(READY_LINE_PREFIX)) {
            try {
              const info = parseBridgeReadyLine(line.trim());
              this.info = info;
              if (info.authTokenFile && fs.existsSync(info.authTokenFile)) {
                this.authToken = fs.readFileSync(info.authTokenFile, 'utf8').trim();
              }
              clearTimeout(timer);
              logger.info('sdk-bridge', 'Bridge ready', { pid: info.pid, url: info.url, version: info.serverVersion });
              resolve(info);
            } catch (err) {
              clearTimeout(timer);
              reject(err);
            }
          }
        }
      });

      child.on('exit', () => {
        this.proc = null;
        this.info = null;
        this.authToken = null;
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  async rpc(servicePath, body = {}) {
    if (!this.info) throw new Error('SDK bridge not started');
    const headers = {
      'content-type': 'application/json',
      'connect-protocol-version': '1',
    };
    if (this.authToken) {
      headers.authorization = `Bearer ${this.authToken}`;
    }
    const res = await fetch(`${this.info.url}${servicePath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`SDK bridge ${servicePath} HTTP ${res.status}`);
    }
    return res.json();
  }

  async shutdown() {
    if (!this.proc) return;
    try {
      await this.rpc(SDK_BRIDGE_SERVICES.shutdown, { graceSeconds: 2 });
    } catch {
      // force kill fallback
    }
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.proc = null;
    this.info = null;
    this.authToken = null;
  }
}

export const sdkBridge = new SdkBridgeManager();
