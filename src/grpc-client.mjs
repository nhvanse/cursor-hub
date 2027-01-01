import http2 from 'node:http2';
import { DEFAULT_API_BASE, loadConfig, redactSensitive } from './config.mjs';
import { refreshOAuthToken, resolveAuthCredentials } from './auth.mjs';
import {
  ConnectStreamDecoder,
  buildCursorHeaders,
  decodeTextToSpeechResponse,
  decodeTranscribeAudioResponse,
  encodeStreamSttFrames,
  encodeTextToSpeechRequest,
  encodeTranscribeAudioRequest,
  encodeUnifiedChatRequest,
  extractChatTextFromProto,
  normalizeVoiceLanguage,
} from './proto.mjs';
import { logger } from './logger.mjs';

export const CURSOR_RPC_ENDPOINTS = {
  getCurrentPeriodUsage: '/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
  getPlanInfo: '/aiserver.v1.DashboardService/GetPlanInfo',
  getUserPrivacyMode: '/aiserver.v1.DashboardService/GetUserPrivacyMode',
  getEmail: '/aiserver.v1.AuthService/GetEmail',
  availableModels: '/aiserver.v1.AiService/AvailableModels',
  streamUnifiedChat: '/aiserver.v1.ChatService/StreamUnifiedChatWithTools',
  getRealtimeVoice: '/aiserver.v1.AiService/GetRealtimeVoice',
  mintRealtimeVoiceSecret: '/aiserver.v1.AiService/MintRealtimeVoiceSecret',
  streamStt: '/aiserver.v1.AiService/StreamStt',
  transcribeAudio: '/aiserver.v1.AiService/TranscribeAudio',
  textToSpeech: '/aiserver.v1.AiService/TextToSpeech',
};

/**
 * Normalize Cursor DashboardService/GetCurrentPeriodUsage response.
 * Mirrors Cursor web dashboard meters (handles Pro/Pro+/Ultra % pools AND Enterprise dollar caps,
 * avoiding the bonusSpend > 100% pitfall documented in paseo#2403).
 */
export function normalizeUsageResponse(rawUsage, rawPlan = null) {
  const usage = rawUsage || {};
  const planUsage = usage.planUsage || {};
  const spendLimit = usage.spendLimitUsage || {};

  const toNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const toMs = (v) => {
    if (!v) return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const billingCycleStart = toMs(usage.billingCycleStart);
  const billingCycleEnd = toMs(usage.billingCycleEnd);
  const now = Date.now();
  const resetsInMs = billingCycleEnd ? Math.max(0, billingCycleEnd - now) : null;

  const autoPercentUsed = toNum(planUsage.autoPercentUsed);
  const apiPercentUsed = toNum(planUsage.apiPercentUsed);
  const totalPercentUsed = toNum(planUsage.totalPercentUsed);

  const includedSpendCents = toNum(planUsage.includedSpend);
  const bonusSpendCents = toNum(planUsage.bonusSpend);
  const totalSpendCents = toNum(planUsage.totalSpend);
  const limitCents = toNum(planUsage.limit);
  const remainingCents = toNum(planUsage.remaining);

  const onDemandLimitCents = toNum(spendLimit.individualLimit);
  const onDemandRemainingCents = toNum(spendLimit.individualRemaining);
  const onDemandUsedCents =
    onDemandLimitCents != null && onDemandRemainingCents != null
      ? Math.max(0, onDemandLimitCents - onDemandRemainingCents)
      : toNum(spendLimit.individualUsed);

  const pools = [];
  if (autoPercentUsed != null) {
    pools.push({
      id: 'auto',
      label: 'Cursor Models (Auto)',
      percentUsed: Number(autoPercentUsed.toFixed(2)),
      percentLeft: Number(Math.max(0, 100 - autoPercentUsed).toFixed(2)),
      unit: 'percent',
    });
  }
  if (apiPercentUsed != null) {
    pools.push({
      id: 'api',
      label: 'Other Models (API Pool)',
      percentUsed: Number(apiPercentUsed.toFixed(2)),
      percentLeft: Number(Math.max(0, 100 - apiPercentUsed).toFixed(2)),
      unit: 'percent',
    });
  }
  if (totalPercentUsed != null && pools.length === 0) {
    pools.push({
      id: 'total',
      label: 'Included Total',
      percentUsed: Number(totalPercentUsed.toFixed(2)),
      percentLeft: Number(Math.max(0, 100 - totalPercentUsed).toFixed(2)),
      unit: 'percent',
    });
  }

  return {
    planName: rawPlan?.planName || usage.planName || 'Unknown',
    planPriceDollars: rawPlan?.price != null ? Number(rawPlan.price) : null,
    tier: rawPlan?.tier || null,
    isPercentageBased: pools.length > 0,
    pools,
    spend: {
      includedDollars: includedSpendCents != null ? includedSpendCents / 100 : null,
      bonusDollars: bonusSpendCents != null ? bonusSpendCents / 100 : null,
      totalDollars: totalSpendCents != null ? totalSpendCents / 100 : null,
      limitDollars: limitCents != null ? limitCents / 100 : null,
      remainingDollars: remainingCents != null ? remainingCents / 100 : null,
    },
    onDemand: {
      usedDollars: onDemandUsedCents != null ? onDemandUsedCents / 100 : null,
      limitDollars: onDemandLimitCents != null ? onDemandLimitCents / 100 : null,
      remainingDollars: onDemandRemainingCents != null ? onDemandRemainingCents / 100 : null,
    },
    billingCycleStart: billingCycleStart ? new Date(billingCycleStart).toISOString() : null,
    billingCycleEnd: billingCycleEnd ? new Date(billingCycleEnd).toISOString() : null,
    resetsInLabel: resetsInMs != null ? formatDurationShort(resetsInMs) : null,
    displayMessage: usage.displayMessage || null,
    autoModelDisplayMessage: usage.autoModelSelectedDisplayMessage || null,
    rawPresent: Boolean(rawUsage),
  };
}

function formatDurationShort(ms) {
  const totalHours = Math.floor(ms / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days > 0) return `${days}d ${hours}h`;
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export class CursorGrpcClient {
  constructor(options = {}) {
    const cfg = loadConfig();
    this.baseUrl = (options.baseUrl || cfg.apiBaseUrl || DEFAULT_API_BASE).replace(/\/$/, '');
    this.clientVersion = options.clientVersion || cfg.clientVersion;
    this.ghostMode = options.ghostMode ?? cfg.ghostMode;
    this.cachedToken = options.accessToken || null;
    this.cachedRefresh = options.refreshToken || null;
    this.cachedMachineId = options.machineId || null;
  }

  async _getAuth() {
    if (this.cachedToken) {
      return {
        authenticated: true,
        accessToken: this.cachedToken,
        refreshToken: this.cachedRefresh,
        machineId: this.cachedMachineId,
      };
    }
    return resolveAuthCredentials();
  }

  _host() {
    try {
      return new URL(this.baseUrl).host;
    } catch {
      return 'api2.cursor.sh';
    }
  }

  async previewHeaders(contentType = 'application/json') {
    const auth = await this._getAuth();
    const token = auth.accessToken || 'preview-placeholder-token';
    const headers = buildCursorHeaders(token, {
      host: this._host(),
      machineId: auth.machineId,
      clientVersion: this.clientVersion,
      ghostMode: this.ghostMode,
      contentType,
    });
    const safe = {};
    for (const [k, v] of Object.entries(headers)) {
      safe[k] = k === 'authorization' ? (auth.accessToken ? 'Bearer [REDACTED]' : '(missing token)') : v;
    }
    return {
      authenticated: auth.authenticated,
      baseUrl: this.baseUrl,
      host: this._host(),
      headers: safe,
    };
  }

  async unaryJson(rpcPath, body = {}, retried = false) {
    const auth = await this._getAuth();
    if (!auth.accessToken) {
      const err = new Error('No Cursor auth token available (Keychain, auth.json, state.vscdb, or CURSOR_API_KEY)');
      err.code = 'UNAUTHENTICATED';
      throw err;
    }
    const headers = buildCursorHeaders(auth.accessToken, {
      host: this._host(),
      machineId: auth.machineId,
      clientVersion: this.clientVersion,
      ghostMode: this.ghostMode,
      contentType: 'application/json',
    });
    const url = `${this.baseUrl}${rpcPath}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 && !retried && auth.refreshToken) {
      try {
        const refreshed = await refreshOAuthToken(auth.refreshToken, { apiBaseUrl: this.baseUrl });
        if (refreshed.accessToken) {
          this.cachedToken = refreshed.accessToken;
          this.cachedRefresh = refreshed.refreshToken;
          return this.unaryJson(rpcPath, body, true);
        }
      } catch (refreshErr) {
        logger.warn('grpc', '401 auto-refresh failed', { error: refreshErr.message });
      }
    }
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`Connect-RPC ${rpcPath} failed (HTTP ${res.status}): ${redactSensitive(text.slice(0, 240))}`);
      err.status = res.status;
      throw err;
    }
    try {
      return { status: res.status, data: JSON.parse(text || '{}'), rpcPath };
    } catch {
      return { status: res.status, data: { raw: text.slice(0, 400) }, rpcPath };
    }
  }

  async getCurrentPeriodUsage() {
    const [usageRes, planRes] = await Promise.allSettled([
      this.unaryJson(CURSOR_RPC_ENDPOINTS.getCurrentPeriodUsage, {}),
      this.unaryJson(CURSOR_RPC_ENDPOINTS.getPlanInfo, {}),
    ]);
    if (usageRes.status === 'rejected') {
      throw usageRes.reason;
    }
    const planData = planRes.status === 'fulfilled' ? planRes.value.data : null;
    return {
      source: 'live-grpc',
      endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.getCurrentPeriodUsage}`,
      normalized: normalizeUsageResponse(usageRes.value.data, planData),
      rawUsage: usageRes.value.data,
      rawPlan: planData,
    };
  }

  async getEmail() {
    const res = await this.unaryJson(CURSOR_RPC_ENDPOINTS.getEmail, {});
    return { source: 'live-grpc', email: res.data?.email || null, data: res.data };
  }

  async listModels() {
    const res = await this.unaryJson(CURSOR_RPC_ENDPOINTS.availableModels, {});
    const list = res.data?.models || [];
    return {
      source: 'live-grpc',
      models: list.map((m) =>
        typeof m === 'string'
          ? { id: m, label: m, provider: 'cursor' }
          : { id: m.name || m.id, label: m.clientDisplayName || m.name || m.id, provider: m.provider || 'cursor', supportsEffort: Boolean(m.supportsEffort) }
      ),
    };
  }

  /**
   * Stream chat over HTTP/2 Connect-Proto (`application/connect+proto`).
   * Uses Node's native `node:http2` module — no external grpc package needed.
   */
  async streamChat(messages, model = 'default', opts = {}, onEvent = () => {}) {
    const auth = await this._getAuth();
    if (!auth.accessToken) {
      throw new Error('No Cursor auth token available for direct gRPC streaming');
    }
    const body = encodeUnifiedChatRequest(messages, model, opts);
    const headers = buildCursorHeaders(auth.accessToken, {
      host: this._host(),
      machineId: auth.machineId,
      clientVersion: this.clientVersion,
      ghostMode: this.ghostMode,
      contentType: 'application/connect+proto',
    });
    headers['connect-accept-encoding'] = 'gzip';
    headers[':method'] = 'POST';
    headers[':path'] = CURSOR_RPC_ENDPOINTS.streamUnifiedChat;

    return new Promise((resolve, reject) => {
      const client = http2.connect(this.baseUrl);
      const decoder = new ConnectStreamDecoder();
      let fullText = '';
      let frameCount = 0;
      let statusCode = 0;

      client.on('error', (err) => {
        client.close();
        reject(err);
      });

      const req = client.request(headers);
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          req.close(http2.constants.NGHTTP2_CANCEL);
          client.close();
          resolve({ text: fullText, frames: frameCount, aborted: true });
        });
      }

      req.on('response', (resHeaders) => {
        statusCode = Number(resHeaders[':status'] || 0);
        if (statusCode !== 200) {
          let errBuf = '';
          req.on('data', (c) => { errBuf += c.toString('utf8'); });
          req.on('end', () => {
            client.close();
            reject(new Error(`gRPC HTTP/2 stream failed (status ${statusCode}): ${redactSensitive(errBuf.slice(0, 240))}`));
          });
        }
      });

      req.on('data', (chunk) => {
        if (statusCode !== 200) return;
        const frames = decoder.feed(chunk);
        for (const frame of frames) {
          frameCount++;
          if (frame.kind === 'error') {
            onEvent({ type: 'error', error: frame.json.error });
            continue;
          }
          if (frame.kind === 'end-stream') {
            onEvent({ type: 'end', frames: frameCount });
            continue;
          }
          const delta = extractChatTextFromProto(frame.payload);
          if (delta) {
            fullText += delta;
            onEvent({ type: 'delta', text: delta, frameIndex: frameCount, bytes: frame.length });
          }
        }
      });

      req.on('end', () => {
        client.close();
        resolve({ text: fullText, frames: frameCount, status: statusCode });
      });

      req.on('error', (err) => {
        client.close();
        reject(err);
      });

      req.write(body);
      req.end();
    });
  }

  /**
   * Perform a unary Connect-Proto (`application/proto`) RPC call and return raw response bytes.
   * Handles 401 refresh and flags Pro-gated "Upgrade to Pro." errors explicitly.
   */
  async unaryProto(rpcPath, requestBuf, retried = false) {
    const auth = await this._getAuth();
    if (!auth.accessToken) {
      const err = new Error('No Cursor auth token available (Keychain, auth.json, state.vscdb, or CURSOR_API_KEY)');
      err.code = 'UNAUTHENTICATED';
      throw err;
    }
    const headers = buildCursorHeaders(auth.accessToken, {
      host: this._host(),
      machineId: auth.machineId,
      clientVersion: this.clientVersion,
      ghostMode: this.ghostMode,
      contentType: 'application/proto',
    });
    const url = `${this.baseUrl}${rpcPath}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: requestBuf,
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 && !retried && auth.refreshToken) {
      try {
        const refreshed = await refreshOAuthToken(auth.refreshToken, { apiBaseUrl: this.baseUrl });
        if (refreshed.accessToken) {
          this.cachedToken = refreshed.accessToken;
          this.cachedRefresh = refreshed.refreshToken;
          return this.unaryProto(rpcPath, requestBuf, true);
        }
      } catch (refreshErr) {
        logger.warn('grpc', '401 auto-refresh failed on proto RPC', { error: refreshErr.message });
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const upgradeRequired = res.status === 401 && /upgrade to pro/i.test(errText);
      const err = new Error(
        `Connect-Proto ${rpcPath} failed (HTTP ${res.status}): ${redactSensitive(errText.slice(0, 240))}`
      );
      err.status = res.status;
      err.upgradeRequired = upgradeRequired;
      throw err;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buffer: buf, rpcPath };
  }

  /**
   * Check whether Cursor Realtime Voice is enabled and which default voiceId is configured.
   */
  async getRealtimeVoice() {
    const res = await this.unaryJson(CURSOR_RPC_ENDPOINTS.getRealtimeVoice, {});
    return {
      source: 'live-grpc',
      endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.getRealtimeVoice}`,
      voiceId: res.data?.voiceId || 'ara',
      voiceChat: res.data?.voiceChat || 'VOICE_CHAT_STATE_UNKNOWN',
      enabled: res.data?.voiceChat === 'VOICE_CHAT_STATE_ON',
      data: res.data,
    };
  }

  /**
   * Mint a short-lived xAI Realtime Voice secret via `AiService/MintRealtimeVoiceSecret`.
   * NOTE: Callers must NEVER log or leak `clientSecret` to browser clients.
   */
  async mintRealtimeVoiceSecret({ surface = 'desk', language = 'en', agentId = null } = {}) {
    const payload = {
      surface,
      language: normalizeVoiceLanguage(language),
    };
    if (agentId) payload.agentId = agentId;
    const res = await this.unaryJson(CURSOR_RPC_ENDPOINTS.mintRealtimeVoiceSecret, payload);
    const d = res.data || {};
    return {
      source: 'live-grpc',
      endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.mintRealtimeVoiceSecret}`,
      clientSecret: d.clientSecret || d.client_secret || '',
      model: d.model || 'grok-voice-3.0',
      websocketUrl: d.websocketUrl || d.websocket_url || 'wss://api.x.ai/v1/realtime?strip_transcript_speech_tags=true',
      voiceId: d.voiceId || d.voice_id || 'ara',
      idleSeconds: Number(d.idleSeconds || d.idle_seconds || 600),
    };
  }

  /**
   * Primary Cursor voice dictation path: BiDi HTTP/2 Connect-JSON `AiService/StreamStt`.
   * Sends 5-byte enveloped frames: config -> audio.pcm16 chunks -> TYPE_STOP -> end-stream (0x02 {}).
   */
  async streamStt({ chunks = [], language = 'en', signal } = {}, onEvent = () => {}) {
    const auth = await this._getAuth();
    if (!auth.accessToken) {
      const err = new Error('No Cursor auth token available for AiService/StreamStt');
      err.code = 'UNAUTHENTICATED';
      throw err;
    }
    const framesToSend = encodeStreamSttFrames(chunks, language);
    const headers = buildCursorHeaders(auth.accessToken, {
      host: this._host(),
      machineId: auth.machineId,
      clientVersion: this.clientVersion,
      ghostMode: this.ghostMode,
      contentType: 'application/connect+json',
    });
    headers[':method'] = 'POST';
    headers[':path'] = CURSOR_RPC_ENDPOINTS.streamStt;

    return new Promise((resolve, reject) => {
      const client = http2.connect(this.baseUrl);
      const decoder = new ConnectStreamDecoder();
      const events = [];
      let statusCode = 0;
      let latestText = '';
      let finalText = '';

      const finishReject = (err) => {
        try { client.close(); } catch { /* ignore */ }
        reject(err);
      };

      client.on('error', finishReject);

      const req = client.request(headers);
      if (signal) {
        signal.addEventListener('abort', () => {
          try { req.close(http2.constants.NGHTTP2_CANCEL); } catch { /* ignore */ }
          try { client.close(); } catch { /* ignore */ }
          resolve({ source: 'live-grpc', text: finalText || latestText, events, aborted: true, status: statusCode });
        });
      }

      req.on('response', (resHeaders) => {
        statusCode = Number(resHeaders[':status'] || 0);
        if (statusCode !== 200) {
          let errBuf = '';
          req.on('data', (c) => { errBuf += c.toString('utf8'); });
          req.on('end', () => {
            const err = new Error(`StreamStt failed (HTTP ${statusCode}): ${redactSensitive(errBuf.slice(0, 240))}`);
            err.status = statusCode;
            finishReject(err);
          });
        }
      });

      req.on('data', (chunk) => {
        if (statusCode !== 200) return;
        const frames = decoder.feed(chunk);
        for (const frame of frames) {
          let parsed = frame.json;
          if (!parsed && frame.payload?.length) {
            try {
              parsed = JSON.parse(frame.payload.toString('utf8'));
            } catch {
              parsed = null;
            }
          }
          if (!parsed) continue;
          if (parsed.error) {
            const msg = parsed.error.message || JSON.stringify(parsed.error);
            const err = new Error(`StreamStt error: ${redactSensitive(msg)}`);
            err.code = parsed.error.code;
            events.push({ type: 'error', error: redactSensitive(msg) });
            onEvent({ type: 'error', error: redactSensitive(msg) });
            finishReject(err);
            return;
          }
          if (typeof parsed.text === 'string') {
            latestText = parsed.text;
            if (parsed.isFinal || parsed.kind === 'KIND_FINAL') {
              finalText = finalText ? `${finalText} ${parsed.text}`.trim() : parsed.text;
            }
            const evt = {
              type: parsed.isFinal || parsed.kind === 'KIND_FINAL' ? 'final' : 'partial',
              text: parsed.text,
              isFinal: Boolean(parsed.isFinal || parsed.kind === 'KIND_FINAL'),
              kind: parsed.kind || null,
            };
            events.push(evt);
            onEvent(evt);
          }
        }
      });

      req.on('end', () => {
        try { client.close(); } catch { /* ignore */ }
        resolve({
          source: 'live-grpc',
          endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.streamStt}`,
          text: (finalText || latestText).trim(),
          events,
          status: statusCode,
        });
      });

      req.on('error', finishReject);

      for (const f of framesToSend) {
        req.write(f);
      }
      req.end();
    });
  }

  /**
   * Optional unary dictation RPC `AiService/TranscribeAudio` (may return 401 "Upgrade to Pro.").
   */
  async transcribeAudio({ audioBase64, mimeType = 'audio/wav', language = 'en' } = {}) {
    const audioBuf = Buffer.from(String(audioBase64 || ''), 'base64');
    if (!audioBuf.length) {
      throw new Error('Empty audio payload for TranscribeAudio');
    }
    const reqBuf = encodeTranscribeAudioRequest(audioBuf, mimeType, language);
    const res = await this.unaryProto(CURSOR_RPC_ENDPOINTS.transcribeAudio, reqBuf);
    const decoded = decodeTranscribeAudioResponse(res.buffer);
    return {
      source: 'live-grpc',
      endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.transcribeAudio}`,
      text: decoded.text,
      transcriptionTimeMs: decoded.transcriptionTimeMs,
    };
  }

  /**
   * Optional unary TTS RPC `AiService/TextToSpeech` (may return 401 "Upgrade to Pro.").
   */
  async textToSpeech({ text, voiceId = 'ara', language = 'en', speed = 1.0, withTimestamps = false } = {}) {
    const clean = String(text || '').trim();
    if (!clean) {
      throw new Error('Empty text for TextToSpeech');
    }
    const reqBuf = encodeTextToSpeechRequest(clean, { voiceId, language, speed, withTimestamps });
    const res = await this.unaryProto(CURSOR_RPC_ENDPOINTS.textToSpeech, reqBuf);
    const decoded = decodeTextToSpeechResponse(res.buffer);
    return {
      source: 'live-grpc',
      endpoint: `${this.baseUrl}${CURSOR_RPC_ENDPOINTS.textToSpeech}`,
      audio: decoded.audio,
      mimeType: decoded.mimeType || 'audio/mpeg',
      synthesisTimeMs: decoded.synthesisTimeMs,
    };
  }
}
