import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_NAME,
  APP_VERSION,
  atomicWriteJson,
  getPaths,
  loadConfig,
  normalizeDir,
  redactSensitive,
  saveConfig,
  validatePort,
} from './config.mjs';
import { getPublicAuthStatus, refreshOAuthToken, resolveAuthCredentials } from './auth.mjs';
import { CURSOR_RPC_ENDPOINTS, CursorGrpcClient } from './grpc-client.mjs';
import { ConnectStreamDecoder, encodeConnectEnvelope, generateCursorChecksum } from './proto.mjs';
import { FALLBACK_MODELS, detectCliBinaries, getPrimaryCli, listCliModels, probeAcpSupport, probeCliStatus, runCliPrompt } from './cli-adapter.mjs';
import { detectSdkBridgeBinary } from './sdk-bridge.mjs';
import { getSimulatedUsage, runSimulatedTurn } from './simulator.mjs';
import { commitChanges, discardFile, getGitDiff, getGitStatus, pushChanges, stageFile, suggestCommitMessage, unstageFile } from './git.mjs';
import { discoverWorkspaces, listWorkspaceTree, readWorkspaceFile, scanCustomizations, searchWorkspaceFiles } from './workspace.mjs';
import { scanHubProcesses, terminateStrayProcesses } from './process-scanner.mjs';
import { store } from './store.mjs';
import { terminals } from './terminal.mjs';
import { realtimeVoiceRelay } from './realtime-voice.mjs';
import { PromptScheduler, computeNextRunAt, normalizeScheduleInput } from './scheduler.mjs';
import { HubSecurity } from './security.mjs';
import { logger } from './logger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

async function resolveActiveBackend(requested, auth) {
  const cli = await getPrimaryCli();
  const sdk = await detectSdkBridgeBinary();
  if (requested && requested !== 'auto') {
    if (requested === 'cli' && cli) return 'cli';
    if (requested === 'acp' && cli) return 'acp';
    if (requested === 'grpc' && auth.authenticated) return 'grpc';
    if (requested === 'sdk' && sdk.available) return 'sdk';
    if (requested === 'sim') return 'sim';
    return requested;
  }
  if (cli) {
    const cliStatus = await probeCliStatus().catch(() => ({ authenticated: false }));
    if (cliStatus.authenticated) return 'cli';
  }
  if (auth.authenticated) return 'grpc';
  if (sdk.available) return 'sdk';
  return 'sim';
}

export async function createHubServer(options = {}) {
  const cfg = loadConfig();
  const port = validatePort(options.port ?? cfg.port, { allowEphemeral: true });
  const startedAt = Date.now();
  const security = new HubSecurity(port, {
    bootstrapToken: options.bootstrapToken,
    disableAuth: options.disableAuth,
  });

  // Register any --add-dir workspaces
  if (options.addDirs && options.addDirs.length > 0) {
    saveConfig({
      dirs: [...cfg.dirs, ...options.addDirs],
      activeWorkspace: options.cwd ? normalizeDir(options.cwd) : normalizeDir(options.addDirs[0]),
    });
  } else if (options.cwd) {
    const cwdNorm = normalizeDir(options.cwd);
    saveConfig({
      dirs: cfg.dirs.includes(cwdNorm) ? cfg.dirs : [cwdNorm, ...cfg.dirs],
      activeWorkspace: cwdNorm,
    });
  } else if (cfg.dirs.length === 0) {
    const cwdNorm = normalizeDir(process.cwd());
    saveConfig({ dirs: [cwdNorm], activeWorkspace: cwdNorm });
  }

  // Ensure at least one starter thread exists for smooth first load
  store.ensureLoaded();
  if (store.listThreads({ includeArchived: true }).length === 0) {
    const curCfg = loadConfig();
    const t = store.createThread({
      title: 'Welcome to Cursor Hub',
      workspace: curCfg.activeWorkspace || process.cwd(),
      model: curCfg.defaultModel,
      mode: curCfg.defaultMode,
      effort: curCfg.defaultEffort,
      permission: curCfg.defaultPermission,
      backend: curCfg.backend,
    });
    store.appendMessage(t.id, {
      role: 'assistant',
      simulated: true,
      content: [
        `Welcome to **Cursor Hub (Grok Build)** — a local browser visual workspace built to mirror **\`agy --hub\`** for Cursor / Grok Build CLI.`,
        '',
        `- **Auth**: Reads macOS Keychain (\`cursor-access-token\` / \`cursor-refresh-token\` / \`cursor-api-key\` under \`cursor-user\`), encrypted Cursor.app \`Cursor Safe Storage\` v10 tokens (\`Cursor Key\` & \`Cursor\`), \`~/.cursor/auth.json\`, or \`CURSOR_API_KEY\`.`,
        `- **Transports**: Supports **\`grok\` / \`cursor-agent\` CLI** (\`stream-json\`), **ACP stdio**, **direct Connect-RPC / gRPC** (\`api2.cursor.sh\`), and **\`cursor-sdk-bridge\` (\`sdk.v1\`)** — with a clearly labeled **Simulation Mode** when no live CLI/token is attached.`,
        `- **Panels**: Open **Review** (git diffs, inline comments, stage/commit), **Files**, **Terminal**, **Artifacts**, **Workflows**, **Plugins & MCP**, **Hub Manager**, or **gRPC & Auth** from the Overview panel on the right.`,
        '',
        `Try typing **\`/plan\`**, **\`/usage\`**, **\`/diff\`**, **\`/workflow\`**, or press **\`Ctrl+K\`** to open the command palette!`,
      ].join('\n'),
    });
  }

  const activeRuns = new Map(); // threadId -> AbortController

  const scheduler = new PromptScheduler({
    store,
    executePrompt: async (sch) => {
      const curCfg = loadConfig();
      const auth = await resolveAuthCredentials();
      const effectiveBackend = await resolveActiveBackend(sch.backend || curCfg.backend, auth);
      const t = store.createThread({
        title: `[Scheduled] ${sch.name}`,
        workspace: sch.workspace || curCfg.activeWorkspace || process.cwd(),
        model: sch.model || curCfg.defaultModel || 'auto',
        mode: sch.mode || curCfg.defaultMode || 'agent',
        effort: sch.effort || curCfg.defaultEffort || 'high',
        permission: sch.permission || curCfg.defaultPermission || 'auto-review',
        backend: effectiveBackend,
      });
      store.appendMessage(t.id, { role: 'user', content: sch.prompt, scheduled: true, scheduleId: sch.id });
      let assistantText = '';
      let thinkingText = '';
      const toolCalls = [];
      let durationMs = null;
      const onEvt = (evt) => {
        if (evt.type === 'delta' || evt.type === 'assistant') assistantText += evt.text || '';
        else if (evt.type === 'thinking') thinkingText += (thinkingText ? '\n' : '') + (evt.text || '');
        else if (evt.type === 'tool_call') toolCalls.push(evt);
        else if (evt.type === 'artifact') store.upsertArtifact(t.id, evt.artifact);
        else if (evt.type === 'subagent') store.upsertSubagent(t.id, evt.subagent);
        else if (evt.type === 'result') durationMs = evt.durationMs || durationMs;
      };
      if (effectiveBackend === 'cli') {
        await runCliPrompt(
          { prompt: sch.prompt, cwd: t.workspace, model: t.model, mode: t.mode, permission: t.permission, effort: t.effort, apiKey: auth.apiKey || null },
          onEvt
        );
      } else if (effectiveBackend === 'grpc') {
        const client = new CursorGrpcClient();
        await client.streamChat(
          [{ role: 'user', content: sch.prompt }],
          t.model || 'default',
          { conversationId: t.id, chatModeEnum: t.mode === 'ask' ? 1 : 3 },
          onEvt
        );
      } else {
        await runSimulatedTurn(
          { prompt: sch.prompt, cwd: t.workspace, model: t.model, mode: t.mode, effort: t.effort },
          onEvt
        );
      }
      const msg = store.appendMessage(t.id, {
        role: 'assistant',
        content: assistantText || '(Scheduled run finished with empty reply)',
        thinking: thinkingText || null,
        toolCalls,
        backend: effectiveBackend,
        simulated: effectiveBackend === 'sim',
        durationMs,
        scheduled: true,
        scheduleId: sch.id,
      });
      store.updateThread(t.id, { status: 'idle', needsAttention: true });
      return { threadId: t.id, messageId: msg.id, backend: effectiveBackend, preview: msg.content.slice(0, 160) };
    },
  });
  scheduler.start();

  async function buildStatusSnapshot() {
    const curCfg = loadConfig();
    const [cliBins, acp, sdk, auth, processes] = await Promise.all([
      detectCliBinaries(),
      probeAcpSupport(),
      detectSdkBridgeBinary(),
      getPublicAuthStatus(),
      scanHubProcesses(process.pid),
    ]);
    const effectiveBackend = await resolveActiveBackend(curCfg.backend, auth);
    const activeWs = curCfg.activeWorkspace || process.cwd();
    const git = await getGitStatus(activeWs).catch(() => ({ isRepo: false, files: [], totals: { added: 0, deleted: 0 } }));
    const discovered = discoverWorkspaces(curCfg.dirs, curCfg.ignoredDirs);

    return {
      name: APP_NAME,
      version: APP_VERSION,
      pid: process.pid,
      port: security.port,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      backendRequested: curCfg.backend,
      backendEffective: effectiveBackend,
      isSimulated: effectiveBackend === 'sim',
      activeWorkspace: activeWs,
      workspaces: curCfg.dirs,
      ignoredWorkspaces: curCfg.ignoredDirs,
      discoveredWorkspaces: discovered,
      git,
      cliBinaries: cliBins,
      acp,
      sdkBridge: sdk,
      auth,
      activeRunCount: activeRuns.size,
      activeRunThreadIds: [...activeRuns.keys()],
      processes,
      strayCount: processes.filter((p) => p.isStray).length,
      staleCount: processes.filter((p) => p.staleBinary).length,
      sshForwardCommand: `ssh -L ${security.port}:localhost:${security.port} user@remote-host`,
      config: {
        ...curCfg,
      },
    };
  }

  // Persist non-secret daemon state
  const writeStateFile = (extra = {}) => {
    try {
      atomicWriteJson(getPaths().state, {
        pid: process.pid,
        port,
        startedAt,
        version: APP_VERSION,
        url: `http://127.0.0.1:${port}`,
        ...extra,
      }, 0o600);
    } catch { /* ignore */ }
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${security.port}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    // Public loopback health probe (never exposes secrets)
    if (pathname === '/healthz' && method === 'GET') {
      return sendJson(res, 200, { ok: true, name: APP_NAME, version: APP_VERSION, pid: process.pid, port: security.port });
    }

    // Strict loopback Host & Origin guard (matches agy --hub)
    const hostCheck = security.checkHostAndOrigin(req);
    if (!hostCheck.ok) {
      return sendJson(res, hostCheck.status, { error: hostCheck.error });
    }

    // Static assets (HTML/CSS/JS shell loads before #t= bootstrap POST)
    if (method === 'GET' && !pathname.startsWith('/api/')) {
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, safeRel);
      if (fullPath.startsWith(PUBLIC_DIR + path.sep) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, {
          'content-type': MIME_TYPES[ext] || 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }
      // SPA fallback
      const indexHtml = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        fs.createReadStream(indexHtml).pipe(res);
        return;
      }
      return sendJson(res, 404, { error: 'Not found' });
    }

    // Bootstrap authentication endpoint (consumes #t=<token> sent in POST body)
    if (pathname === '/api/auth/bootstrap' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const session = security.bootstrap(body.token);
        if (!session) {
          return sendJson(res, 401, { error: 'Invalid bootstrap token. Open the exact #t=<token> URL printed by cursor-hub.' });
        }
        return sendJson(res, 200, { ok: true, csrf: session.csrf }, { 'set-cookie': session.cookieHeader });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // Require valid session for all remaining /api/* endpoints
    if (!security.isAuthenticated(req, urlObj)) {
      return sendJson(res, 401, { error: 'Unauthorized: open the printed http://127.0.0.1:<port>/#t=<token> URL to authenticate.' });
    }

    try {
      // ---- Status & Config ----
      if (pathname === '/api/status' && method === 'GET') {
        return sendJson(res, 200, await buildStatusSnapshot());
      }

      if (pathname === '/api/config' && method === 'GET') {
        return sendJson(res, 200, loadConfig());
      }

      if (pathname === '/api/config' && method === 'PATCH') {
        const body = await readJsonBody(req);
        const updated = saveConfig(body);
        logger.info('config', 'Updated hub configuration', { backend: updated.backend, theme: updated.theme });
        return sendJson(res, 200, updated);
      }

      // ---- Auth & Keychain ----
      if (pathname === '/api/auth/status' && method === 'GET') {
        const readKeychain = urlObj.searchParams.get('readKeychain') === '1';
        const decryptSafeStorage = urlObj.searchParams.get('decryptSafeStorage') === '1';
        return sendJson(res, 200, await getPublicAuthStatus({ readKeychain, decryptSafeStorage }));
      }

      if (pathname === '/api/auth/refresh' && method === 'POST') {
        const auth = await resolveAuthCredentials({ allowKeychainPrompt: true, allowSafeStorageDecrypt: true });
        if (!auth.refreshToken) {
          return sendJson(res, 400, { error: 'No refresh_token found in active credential source.' });
        }
        const refreshed = await refreshOAuthToken(auth.refreshToken);
        return sendJson(res, 200, { ok: true, hasAccessToken: Boolean(refreshed.accessToken), expiresIn: refreshed.expiresIn });
      }

      if (pathname === '/api/cli/status' && method === 'GET') {
        return sendJson(res, 200, await probeCliStatus());
      }

      // ---- Usage & Models ----
      if (pathname === '/api/usage' && method === 'GET') {
        const forceSim = urlObj.searchParams.get('sim') === '1';
        if (!forceSim) {
          try {
            const client = new CursorGrpcClient();
            const live = await client.getCurrentPeriodUsage();
            return sendJson(res, 200, live);
          } catch (err) {
            const sim = getSimulatedUsage();
            return sendJson(res, 200, { ...sim, fallbackReason: redactSensitive(err.message) });
          }
        }
        return sendJson(res, 200, getSimulatedUsage());
      }

      if (pathname === '/api/models' && method === 'GET') {
        const cliRes = await listCliModels();
        if (cliRes.source !== 'fallback-catalog') {
          return sendJson(res, 200, cliRes);
        }
        try {
          const client = new CursorGrpcClient();
          const live = await client.listModels();
          if (live.models?.length) return sendJson(res, 200, live);
        } catch {
          // fallback catalog
        }
        return sendJson(res, 200, { source: 'fallback-catalog', models: FALLBACK_MODELS });
      }

      // ---- Connect-RPC / gRPC Inspector ----
      if (pathname === '/api/rpc/headers' && method === 'GET') {
        const ct = urlObj.searchParams.get('contentType') || 'application/json';
        const client = new CursorGrpcClient();
        return sendJson(res, 200, await client.previewHeaders(ct));
      }

      if (pathname === '/api/rpc/frame-inspect' && method === 'POST') {
        const body = await readJsonBody(req);
        const flags = Number(body.flags ?? 0);
        const text = String(body.payload || '{}');
        const framed = encodeConnectEnvelope(Buffer.from(text, 'utf8'), flags);
        const decoder = new ConnectStreamDecoder();
        const decoded = decoder.feed(framed);
        return sendJson(res, 200, {
          flags,
          encodedBytes: framed.length,
          headerHex: framed.subarray(0, 5).toString('hex').match(/../g).join(' '),
          encodedBase64: framed.toString('base64'),
          checksumSample: generateCursorChecksum('inspect-token', 'demo-machine-id'),
          decodedFrames: decoded.map((f) => ({
            flags: f.flags,
            length: f.length,
            compressed: f.compressed,
            kind: f.kind,
            text: f.payload.toString('utf8'),
          })),
        });
      }

      if (pathname === '/api/rpc/call' && method === 'POST') {
        const body = await readJsonBody(req);
        const endpointKey = body.endpoint;
        const rpcPath = CURSOR_RPC_ENDPOINTS[endpointKey] || body.rpcPath;
        if (!rpcPath || !rpcPath.startsWith('/aiserver.v1.')) {
          return sendJson(res, 400, { error: 'Unsupported RPC path. Must start with /aiserver.v1.' });
        }
        try {
          const client = new CursorGrpcClient();
          const resRpc = await client.unaryJson(rpcPath, body.payload || {});
          const safeData = JSON.parse(redactSensitive(resRpc.data || {}));
          return sendJson(res, 200, { live: true, ...resRpc, data: safeData });
        } catch (err) {
          return sendJson(res, 200, {
            live: false,
            rpcPath,
            error: redactSensitive(err.message),
            simulatedHint: endpointKey === 'getCurrentPeriodUsage' ? getSimulatedUsage().rawUsage : null,
          });
        }
      }

      // ---- Cursor Voice gRPC & xAI Realtime Relay ----
      if (pathname === '/api/voice/status' && method === 'GET') {
        const curCfg = loadConfig();
        const auth = await resolveAuthCredentials();
        const endpoints = {
          getRealtimeVoice: CURSOR_RPC_ENDPOINTS.getRealtimeVoice,
          mintRealtimeVoiceSecret: CURSOR_RPC_ENDPOINTS.mintRealtimeVoiceSecret,
          streamStt: CURSOR_RPC_ENDPOINTS.streamStt,
          transcribeAudio: CURSOR_RPC_ENDPOINTS.transcribeAudio,
          textToSpeech: CURSOR_RPC_ENDPOINTS.textToSpeech,
        };
        if (!auth.authenticated) {
          return sendJson(res, 200, {
            available: false,
            live: false,
            simulated: true,
            authenticated: false,
            voiceBackend: curCfg.voiceBackend || 'auto',
            voiceId: curCfg.voiceId || 'ara',
            voiceChat: 'UNAUTHENTICATED',
            reason: 'No Cursor auth token found (Keychain, auth.json, state.vscdb, or CURSOR_API_KEY). Falling back to Browser Speech / Simulated Mic.',
            endpoints,
            activeSessions: realtimeVoiceRelay.listPublic(),
          });
        }
        try {
          const client = new CursorGrpcClient();
          const rv = await client.getRealtimeVoice();
          return sendJson(res, 200, {
            available: rv.enabled,
            live: true,
            simulated: false,
            authenticated: true,
            voiceBackend: curCfg.voiceBackend || 'auto',
            voiceId: rv.voiceId || curCfg.voiceId || 'ara',
            voiceChat: rv.voiceChat,
            endpoints,
            activeSessions: realtimeVoiceRelay.listPublic(),
          });
        } catch (err) {
          return sendJson(res, 200, {
            available: false,
            live: false,
            simulated: true,
            authenticated: true,
            voiceBackend: curCfg.voiceBackend || 'auto',
            voiceId: curCfg.voiceId || 'ara',
            voiceChat: 'UNAVAILABLE',
            reason: redactSensitive(err.message),
            endpoints,
            activeSessions: realtimeVoiceRelay.listPublic(),
          });
        }
      }

      if (pathname === '/api/voice/stream-stt' && method === 'POST') {
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const curCfg = loadConfig();
        const chunks = Array.isArray(body.chunks)
          ? body.chunks
          : body.pcm16Base64
            ? [body.pcm16Base64]
            : [];
        if (!chunks.length) {
          return sendJson(res, 400, { error: 'Missing PCM16 audio chunks (`chunks` or `pcm16Base64`).' });
        }
        try {
          const client = new CursorGrpcClient();
          const stt = await client.streamStt({
            chunks,
            language: body.language || curCfg.voiceLang || 'en',
          });
          return sendJson(res, 200, { live: true, transport: 'cursor-stream-stt', ...stt });
        } catch (err) {
          return sendJson(res, err.code === 'UNAUTHENTICATED' ? 401 : 502, {
            live: false,
            transport: 'cursor-stream-stt',
            fallbackRecommended: 'browser',
            error: redactSensitive(err.message),
          });
        }
      }

      if (pathname === '/api/voice/transcribe' && method === 'POST') {
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const curCfg = loadConfig();
        if (!body.audioBase64) {
          return sendJson(res, 400, { error: 'Missing `audioBase64`.' });
        }
        try {
          const client = new CursorGrpcClient();
          const tr = await client.transcribeAudio({
            audioBase64: body.audioBase64,
            mimeType: body.mimeType || 'audio/wav',
            language: body.language || curCfg.voiceLang || 'en',
          });
          return sendJson(res, 200, { live: true, transport: 'cursor-transcribe-audio', ...tr });
        } catch (err) {
          return sendJson(res, err.code === 'UNAUTHENTICATED' || err.status === 401 ? 401 : 502, {
            live: false,
            transport: 'cursor-transcribe-audio',
            upgradeRequired: Boolean(err.upgradeRequired),
            fallbackRecommended: 'stream-stt',
            error: redactSensitive(err.message),
          });
        }
      }

      if (pathname === '/api/voice/tts' && method === 'POST') {
        const body = await readJsonBody(req, 1024 * 1024);
        const curCfg = loadConfig();
        if (!body.text) {
          return sendJson(res, 400, { error: 'Missing `text`.' });
        }
        try {
          const client = new CursorGrpcClient();
          const tts = await client.textToSpeech({
            text: body.text,
            voiceId: body.voiceId || curCfg.voiceId || 'ara',
            language: body.language || curCfg.voiceLang || 'en',
            speed: body.speed ?? curCfg.voiceRate ?? 1.0,
            withTimestamps: Boolean(body.withTimestamps),
          });
          return sendJson(res, 200, {
            live: true,
            transport: 'cursor-tts',
            audioBase64: tts.audio.toString('base64'),
            mimeType: tts.mimeType,
            synthesisTimeMs: tts.synthesisTimeMs,
          });
        } catch (err) {
          return sendJson(res, err.code === 'UNAUTHENTICATED' || err.status === 401 ? 401 : 502, {
            live: false,
            transport: 'cursor-tts',
            upgradeRequired: Boolean(err.upgradeRequired),
            fallbackRecommended: 'browser',
            error: redactSensitive(err.message),
          });
        }
      }

      if (pathname === '/api/voice/realtime-secret' && method === 'POST') {
        const body = await readJsonBody(req);
        const curCfg = loadConfig();
        try {
          const client = new CursorGrpcClient();
          const minted = await client.mintRealtimeVoiceSecret({
            surface: body.surface || 'desk',
            language: body.language || curCfg.voiceLang || 'en',
            agentId: body.agentId || null,
          });
          let websocketHost = 'api.x.ai';
          try { websocketHost = new URL(minted.websocketUrl).host; } catch { /* ignore */ }
          // Never expose the raw clientSecret to browser code; use /api/voice/realtime/start for the server-side relay.
          return sendJson(res, 200, {
            live: true,
            hasClientSecret: Boolean(minted.clientSecret),
            model: minted.model,
            voiceId: minted.voiceId,
            idleSeconds: minted.idleSeconds,
            websocketHost,
            note: 'clientSecret kept strictly server-side; start a live relay session via POST /api/voice/realtime/start.',
          });
        } catch (err) {
          return sendJson(res, err.code === 'UNAUTHENTICATED' ? 401 : 502, {
            live: false,
            hasClientSecret: false,
            fallbackRecommended: 'browser',
            error: redactSensitive(err.message),
          });
        }
      }

      if (pathname === '/api/voice/realtime/start' && method === 'POST') {
        const body = await readJsonBody(req);
        const curCfg = loadConfig();
        try {
          const client = new CursorGrpcClient();
          const session = await realtimeVoiceRelay.createSession({
            grpcClient: client,
            language: body.language || curCfg.voiceLang || 'en',
            voiceId: body.voiceId || curCfg.voiceId || 'ara',
            speed: body.speed ?? curCfg.voiceRate ?? 1.0,
            surface: body.surface || 'desk',
          });
          return sendJson(res, 201, { live: true, transport: 'cursor-realtime-ws', session });
        } catch (err) {
          return sendJson(res, err.code === 'UNAUTHENTICATED' ? 401 : 502, {
            live: false,
            transport: 'cursor-realtime-ws',
            fallbackRecommended: 'browser',
            error: redactSensitive(err.message),
          });
        }
      }

      const rvMatch = pathname.match(/^\/api\/voice\/realtime\/([^/]+)(?:\/(.*))?$/);
      if (rvMatch) {
        const sessionId = decodeURIComponent(rvMatch[1]);
        const sub = rvMatch[2] || '';
        const session = realtimeVoiceRelay.get(sessionId);
        if (sub === 'events' && method === 'GET') {
          if (!session) return sendJson(res, 404, { error: 'Realtime voice session not found' });
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          while (session.bufferedEvents.length) {
            const evt = session.bufferedEvents.shift();
            sendSse(res, 'voice', evt);
          }
          const handler = (evt) => {
            if (!res.writableEnded) sendSse(res, 'voice', evt);
            if (evt.type === 'session_closed' && !res.writableEnded) res.end();
          };
          session.emitter.on('event', handler);
          req.on('close', () => {
            session.emitter.off('event', handler);
          });
          return;
        }
        if (sub === 'audio' && method === 'POST') {
          const body = await readJsonBody(req, 4 * 1024 * 1024);
          const ok = realtimeVoiceRelay.sendAudioChunk(sessionId, body.pcm16Base64 || body.audio || '');
          return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: 'Realtime session not open' });
        }
        if (sub === 'text' && method === 'POST') {
          const body = await readJsonBody(req);
          const ok = realtimeVoiceRelay.sendTextTurn(sessionId, body.text || '');
          return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: 'Realtime session not open' });
        }
        if (sub === 'tool-output' && method === 'POST') {
          const body = await readJsonBody(req);
          const ok = realtimeVoiceRelay.sendToolOutput(sessionId, body.callId, body.output);
          return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: 'Realtime session not open' });
        }
        if (sub === 'interrupt' && method === 'POST') {
          const ok = realtimeVoiceRelay.interrupt(sessionId);
          return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: 'Realtime session not open' });
        }
        if (!sub && method === 'DELETE') {
          return sendJson(res, 200, { ok: realtimeVoiceRelay.closeSession(sessionId) });
        }
      }

      // ---- Threads & Streaming Chat ----
      if (pathname === '/api/threads' && method === 'GET') {
        const includeArchived = urlObj.searchParams.get('includeArchived') === '1';
        return sendJson(res, 200, { threads: store.listThreads({ includeArchived }) });
      }

      if (pathname === '/api/threads' && method === 'POST') {
        const body = await readJsonBody(req);
        const curCfg = loadConfig();
        const t = store.createThread({
          title: body.title,
          workspace: body.workspace || curCfg.activeWorkspace,
          model: body.model || curCfg.defaultModel,
          mode: body.mode || curCfg.defaultMode,
          effort: body.effort || curCfg.defaultEffort,
          permission: body.permission || curCfg.defaultPermission,
          backend: body.backend || curCfg.backend,
        });
        return sendJson(res, 201, t);
      }

      const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)(?:\/(.*))?$/);
      if (threadMatch) {
        const threadId = decodeURIComponent(threadMatch[1]);
        const sub = threadMatch[2] || '';

        if (!sub && method === 'GET') {
          const t = store.getThread(threadId);
          return t ? sendJson(res, 200, t) : sendJson(res, 404, { error: 'Thread not found' });
        }
        if (!sub && method === 'PATCH') {
          const body = await readJsonBody(req);
          const t = store.updateThread(threadId, body);
          return t ? sendJson(res, 200, t) : sendJson(res, 404, { error: 'Thread not found' });
        }
        if (!sub && method === 'DELETE') {
          const ctrl = activeRuns.get(threadId);
          if (ctrl) ctrl.abort();
          const ok = store.deleteThread(threadId);
          return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'Thread not found' });
        }
        if (sub === 'fork' && method === 'POST') {
          const copy = store.forkThread(threadId);
          return copy ? sendJson(res, 201, copy) : sendJson(res, 404, { error: 'Thread not found' });
        }
        if (sub === 'stop' && method === 'POST') {
          const ctrl = activeRuns.get(threadId);
          if (ctrl) {
            ctrl.abort();
            activeRuns.delete(threadId);
            store.updateThread(threadId, { status: 'idle' });
            return sendJson(res, 200, { ok: true, stopped: true });
          }
          return sendJson(res, 200, { ok: true, stopped: false });
        }
        if (sub === 'comments' && method === 'POST') {
          const body = await readJsonBody(req);
          const c = store.addComment(threadId, { ...body, pending: true });
          return c ? sendJson(res, 201, c) : sendJson(res, 404, { error: 'Thread not found' });
        }
        const commentDel = sub.match(/^comments\/([^/]+)$/);
        if (commentDel && method === 'DELETE') {
          const ok = store.removeComment(threadId, decodeURIComponent(commentDel[1]));
          return sendJson(res, 200, { ok });
        }
        const artAction = sub.match(/^artifacts\/([^/]+)\/action$/);
        if (artAction && method === 'POST') {
          const artId = decodeURIComponent(artAction[1]);
          const body = await readJsonBody(req);
          const t = store.getThread(threadId);
          if (!t) return sendJson(res, 404, { error: 'Thread not found' });
          const art = t.artifacts.find((a) => a.id === artId);
          if (!art) return sendJson(res, 404, { error: 'Artifact not found' });
          if (body.action === 'approve') art.status = 'approved';
          else if (body.action === 'reject') art.status = 'rejected';
          else if (body.action === 'refresh' && art.diskPath && fs.existsSync(art.diskPath)) {
            art.content = fs.readFileSync(art.diskPath, 'utf8');
          } else if (body.action === 'comment' && body.text) {
            art.comments = art.comments || [];
            art.comments.push({ id: `ac-${Date.now()}`, line: body.line || null, text: body.text, createdAt: Date.now() });
          }
          store.upsertArtifact(threadId, art);
          return sendJson(res, 200, { ok: true, artifact: art });
        }
        if (sub === 'send' && method === 'POST') {
          const t = store.getThread(threadId);
          if (!t) return sendJson(res, 404, { error: 'Thread not found' });
          const body = await readJsonBody(req);
          const promptText = String(body.prompt || '').trim();
          const pendingComments = (t.comments || []).filter((c) => c.pending);
          if (!promptText && pendingComments.length === 0) {
            return sendJson(res, 400, { error: 'Empty prompt' });
          }

          // Update thread settings if sent with prompt
          store.updateThread(threadId, {
            model: body.model || t.model,
            mode: body.mode || t.mode,
            effort: body.effort || t.effort,
            permission: body.permission || t.permission,
            backend: body.backend || t.backend,
            status: 'running',
            needsAttention: false,
          });

          const commentBlock = pendingComments.length
            ? `\n\nInline review comments:\n` + pendingComments.map((c) => `- ${c.file}:${c.line || ''} — ${c.text}`).join('\n')
            : '';
          const fullPrompt = `${promptText}${commentBlock}`.trim();

          const userMsg = store.appendMessage(threadId, {
            role: 'user',
            content: promptText || '(See attached inline review comments)',
            attachedComments: pendingComments,
            mentions: body.mentions || [],
          });
          store.markCommentsSent(threadId);

          // Set up SSE response
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          sendSse(res, 'user_message', userMsg);

          const controller = new AbortController();
          activeRuns.set(threadId, controller);
          req.on('close', () => {
            if (!res.writableEnded) controller.abort();
          });

          const auth = await resolveAuthCredentials();
          const curCfg = loadConfig();
          const effectiveBackend = await resolveActiveBackend(body.backend || t.backend || curCfg.backend, auth);

          let assistantText = '';
          let thinkingText = '';
          const toolCalls = [];
          let turnChanges = null;
          let runArtifacts = [];
          let runSubagents = [];
          let usageInfo = null;
          let durationMs = null;

          const emit = (evt) => {
            if (evt.type === 'delta') assistantText += evt.text || '';
            else if (evt.type === 'assistant') assistantText += evt.text || '';
            else if (evt.type === 'thinking') thinkingText += (thinkingText ? '\n' : '') + (evt.text || '');
            else if (evt.type === 'tool_call') toolCalls.push(evt);
            else if (evt.type === 'turn_changes') turnChanges = { files: evt.files, totals: evt.totals };
            else if (evt.type === 'artifact') {
              const saved = store.upsertArtifact(threadId, evt.artifact);
              runArtifacts.push(saved);
            } else if (evt.type === 'subagent') {
              store.upsertSubagent(threadId, evt.subagent);
              runSubagents.push(evt.subagent);
            } else if (evt.type === 'result') {
              usageInfo = evt.usage || usageInfo;
              durationMs = evt.durationMs || durationMs;
              if (evt.sessionId) store.updateThread(threadId, { sessionId: evt.sessionId });
            } else if (evt.type === 'session_init' && evt.sessionId) {
              store.updateThread(threadId, { sessionId: evt.sessionId });
            }
            if (!res.writableEnded) {
              sendSse(res, 'event', { ...evt, backend: effectiveBackend });
            }
          };

          try {
            if (effectiveBackend === 'cli') {
              await runCliPrompt(
                {
                  prompt: fullPrompt,
                  cwd: t.workspace,
                  model: body.model || t.model,
                  mode: body.mode || t.mode,
                  permission: body.permission || t.permission,
                  effort: body.effort || t.effort,
                  resumeSessionId: t.sessionId,
                  apiKey: auth.apiKey || null,
                  signal: controller.signal,
                },
                emit
              );
            } else if (effectiveBackend === 'grpc') {
              const client = new CursorGrpcClient();
              const msgs = (store.getThread(threadId)?.messages || []).map((m) => ({
                role: m.role,
                content: m.content,
              }));
              await client.streamChat(
                msgs,
                body.model || t.model || 'default',
                {
                  conversationId: t.id,
                  chatModeEnum: (body.mode || t.mode) === 'ask' ? 1 : 3,
                  signal: controller.signal,
                },
                emit
              );
            } else {
              await runSimulatedTurn(
                {
                  prompt: fullPrompt,
                  cwd: t.workspace,
                  model: body.model || t.model,
                  mode: body.mode || t.mode,
                  effort: body.effort || t.effort,
                  signal: controller.signal,
                },
                emit
              );
            }

            const assistantMsg = store.appendMessage(threadId, {
              role: 'assistant',
              content: assistantText || (controller.signal.aborted ? '(Stopped by user)' : '(No text returned)'),
              thinking: thinkingText || null,
              toolCalls,
              turnChanges,
              artifactIds: runArtifacts.map((a) => a.id),
              backend: effectiveBackend,
              simulated: effectiveBackend === 'sim',
              usage: usageInfo,
              durationMs,
            });
            store.updateThread(threadId, { status: 'idle' });
            if (!res.writableEnded) {
              sendSse(res, 'done', { message: assistantMsg, thread: store.getThread(threadId) });
            }
          } catch (err) {
            logger.error('run', 'Turn execution failed', { threadId, backend: effectiveBackend, error: err.message });
            const errMsg = store.appendMessage(threadId, {
              role: 'assistant',
              content: `Error executing via **${effectiveBackend}**: ${redactSensitive(err.message)}`,
              isError: true,
              backend: effectiveBackend,
            });
            store.updateThread(threadId, { status: 'error', needsAttention: true });
            if (!res.writableEnded) {
              sendSse(res, 'error', { error: redactSensitive(err.message), message: errMsg });
            }
          } finally {
            activeRuns.delete(threadId);
            if (!res.writableEnded) res.end();
          }
          return;
        }
      }

      // ---- Git / Review ----
      const activeWs = normalizeDir(urlObj.searchParams.get('workspace') || loadConfig().activeWorkspace || process.cwd());
      if (pathname === '/api/git/status' && method === 'GET') {
        return sendJson(res, 200, await getGitStatus(activeWs));
      }
      if (pathname === '/api/git/diff' && method === 'GET') {
        const mode = urlObj.searchParams.get('mode') || 'uncommitted';
        const file = urlObj.searchParams.get('file') || null;
        const ignoreWhitespace = urlObj.searchParams.get('ignoreWhitespace') === '1';
        return sendJson(res, 200, await getGitDiff(activeWs, { mode, file, ignoreWhitespace }));
      }
      if (pathname === '/api/git/stage' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await stageFile(body.workspace || activeWs, body.path));
      }
      if (pathname === '/api/git/unstage' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await unstageFile(body.workspace || activeWs, body.path));
      }
      if (pathname === '/api/git/discard' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await discardFile(body.workspace || activeWs, body.path));
      }
      if (pathname === '/api/git/suggest-commit' && method === 'GET') {
        return sendJson(res, 200, { message: await suggestCommitMessage(activeWs) });
      }
      if (pathname === '/api/git/commit' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await commitChanges(body.workspace || activeWs, body));
      }
      if (pathname === '/api/git/push' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await pushChanges(body.workspace || activeWs));
      }

      // ---- Files & Customizations ----
      if (pathname === '/api/files/tree' && method === 'GET') {
        return sendJson(res, 200, { workspace: activeWs, tree: listWorkspaceTree(activeWs) });
      }
      if (pathname === '/api/files/search' && method === 'GET') {
        const q = urlObj.searchParams.get('q') || '';
        return sendJson(res, 200, { workspace: activeWs, files: searchWorkspaceFiles(activeWs, q) });
      }
      if (pathname === '/api/files/read' && method === 'GET') {
        const rel = urlObj.searchParams.get('path') || '';
        return sendJson(res, 200, readWorkspaceFile(activeWs, rel));
      }
      if (pathname === '/api/customizations' && method === 'GET') {
        return sendJson(res, 200, scanCustomizations(activeWs));
      }

      // ---- Integrated Terminal ----
      if (pathname === '/api/terminals' && method === 'GET') {
        return sendJson(res, 200, { terminals: terminals.list() });
      }
      if (pathname === '/api/terminals' && method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, terminals.create(body.cwd || activeWs));
      }
      const termMatch = pathname.match(/^\/api\/terminals\/([^/]+)(?:\/(.*))?$/);
      if (termMatch) {
        const tid = decodeURIComponent(termMatch[1]);
        const sub = termMatch[2] || '';
        if (!sub && method === 'DELETE') {
          return sendJson(res, 200, { ok: terminals.close(tid) });
        }
        if (sub === 'kill' && method === 'POST') {
          return sendJson(res, 200, { ok: terminals.kill(tid) });
        }
        if (sub === 'exec' && method === 'POST') {
          const body = await readJsonBody(req);
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          terminals.exec(
            tid,
            body.command,
            (data) => { if (!res.writableEnded) sendSse(res, 'data', data); },
            (exit) => {
              if (!res.writableEnded) {
                sendSse(res, 'exit', exit);
                res.end();
              }
            }
          );
          return;
        }
      }

      // ---- Hub Manager (Processes, Dirs, Logs, Schedules) ----
      if (pathname === '/api/hub/processes' && method === 'GET') {
        const procs = await scanHubProcesses(process.pid);
        return sendJson(res, 200, { managedPid: process.pid, processes: procs });
      }
      if (pathname === '/api/hub/cleanup-stray' && method === 'POST') {
        const result = await terminateStrayProcesses(process.pid);
        logger.info('hub', 'Cleaned up stray processes', result);
        return sendJson(res, 200, result);
      }
      if (pathname === '/api/hub/dirs' && method === 'POST') {
        const body = await readJsonBody(req);
        const cur = loadConfig();
        const dir = normalizeDir(body.path);
        if (body.action === 'ignore') {
          return sendJson(res, 200, saveConfig({ ignoredDirs: [...cur.ignoredDirs, dir] }));
        }
        if (body.action === 'activate') {
          return sendJson(res, 200, saveConfig({ dirs: [...cur.dirs, dir], activeWorkspace: dir }));
        }
        return sendJson(res, 200, saveConfig({ dirs: [...cur.dirs, dir] }));
      }
      if (pathname === '/api/hub/dirs' && method === 'DELETE') {
        const body = await readJsonBody(req);
        const cur = loadConfig();
        const target = normalizeDir(body.path);
        const nextDirs = cur.dirs.filter((d) => d !== target);
        const nextActive = cur.activeWorkspace === target ? (nextDirs[0] || process.cwd()) : cur.activeWorkspace;
        return sendJson(res, 200, saveConfig({ dirs: nextDirs, activeWorkspace: nextActive }));
      }
      if (pathname === '/api/hub/logs' && method === 'GET') {
        const lines = Number(urlObj.searchParams.get('lines') || 150);
        return sendJson(res, 200, { lines: logger.tail(lines) });
      }
      if (pathname === '/api/hub/logs' && method === 'DELETE') {
        logger.clear();
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/hub/logs/stream' && method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const off = logger.onLine((line) => {
          if (!res.writableEnded) sendSse(res, 'log', { line });
        });
        req.on('close', off);
        return;
      }
      if (pathname === '/api/hub/schedules' && method === 'GET') {
        const list = store.listSchedules().map((s) => ({ ...s, running: scheduler.isRunning(s.id) }));
        return sendJson(res, 200, { schedules: list });
      }
      if (pathname === '/api/hub/schedules/stream' && method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        const onUpdate = (evt) => {
          if (!res.writableEnded) sendSse(res, 'schedule', evt);
        };
        scheduler.on('update', onUpdate);
        req.on('close', () => scheduler.off('update', onUpdate));
        return;
      }
      if (pathname === '/api/hub/schedules' && method === 'POST') {
        const body = await readJsonBody(req);
        try {
          const normalized = normalizeScheduleInput(body, activeWs);
          return sendJson(res, 201, store.addSchedule(normalized));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      const schMatch = pathname.match(/^\/api\/hub\/schedules\/([^/]+)(?:\/(.*))?$/);
      if (schMatch) {
        const sid = decodeURIComponent(schMatch[1]);
        const sub = schMatch[2] || '';
        if (!sub && method === 'PATCH') {
          const existing = store.getSchedule(sid);
          if (!existing) return sendJson(res, 404, { error: 'Schedule not found' });
          const body = await readJsonBody(req);
          const merged = { ...existing, ...body };
          if (body.enabled !== undefined) merged.enabled = Boolean(body.enabled);
          merged.nextRunAt = merged.enabled ? computeNextRunAt(merged) : null;
          return sendJson(res, 200, store.updateSchedule(sid, merged));
        }
        if (sub === 'run' && method === 'POST') {
          try {
            const result = await scheduler.runNow(sid, { scheduled: false });
            return sendJson(res, 200, result);
          } catch (err) {
            return sendJson(res, err.message.includes('not found') ? 404 : 409, { error: redactSensitive(err.message) });
          }
        }
        if (!sub && method === 'DELETE') {
          return sendJson(res, 200, { ok: store.deleteSchedule(sid) });
        }
      }

      return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
    } catch (err) {
      if (String(err.message || '').includes('Path traversal')) {
        return sendJson(res, 403, { error: err.message });
      }
      logger.error('api', `${method} ${pathname} failed`, { error: err.message });
      return sendJson(res, 500, { error: redactSensitive(err.message) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;
  security.port = actualPort;
  writeStateFile({ port: actualPort });
  logger.info('server', `${APP_NAME} v${APP_VERSION} listening on http://127.0.0.1:${actualPort}`);

  return {
    server,
    port: actualPort,
    bootstrapToken: security.bootstrapToken,
    url: `http://127.0.0.1:${actualPort}/#t=${security.bootstrapToken}`,
    scheduler,
    close: async () => {
      scheduler.stop();
      realtimeVoiceRelay.closeAll();
      for (const ctrl of activeRuns.values()) ctrl.abort();
      activeRuns.clear();
      await new Promise((r) => server.close(r));
    },
  };
}
