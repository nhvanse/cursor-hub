import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { redactSensitive } from './config.mjs';
import { normalizeVoiceLanguage } from './proto.mjs';
import { logger } from './logger.mjs';

/**
 * Server-side relay for Cursor / Grok Build Live Voice (`MintRealtimeVoiceSecret` -> xAI Realtime WS).
 * Keeps the minted `clientSecret` strictly on the server; browser connects via loopback SSE + POST.
 */
export function buildRealtimeWsUrl(websocketUrl, model = 'grok-voice-3.0') {
  const base = websocketUrl || 'wss://api.x.ai/v1/realtime?strip_transcript_speech_tags=true';
  try {
    const u = new URL(base);
    if (!u.searchParams.has('model')) {
      u.searchParams.set('model', model || 'grok-voice-3.0');
    }
    return u.toString();
  } catch {
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}model=${encodeURIComponent(model || 'grok-voice-3.0')}`;
  }
}

export function buildSessionUpdatePayload({ voiceId = 'ara', language = 'en', speed = 1.0, instructions = null } = {}) {
  const lang = normalizeVoiceLanguage(language);
  const sysInstructions =
    instructions ||
    [
      'You are Cursor / Grok Build Voice inside Cursor Hub.',
      'Be concise, helpful, and conversational.',
      'When the user asks to inspect, edit, test, or summarize repository files or git state, call the `send_task` tool with the exact coding request, then briefly speak the summarized result back.',
    ].join(' ');

  return {
    type: 'session.update',
    session: {
      voice: voiceId || 'ara',
      instructions: sysInstructions,
      turn_detection: { type: 'server_vad' },
      audio: {
        input: {
          // xAI Realtime requires AudioFormat object (NOT string "pcm16")
          format: { type: 'audio/pcm', rate: 24000 },
          transport: 'json',
          transcription: {
            model: 'grok-transcribe',
            language_hint: lang,
          },
        },
        output: {
          format: { type: 'audio/pcm', rate: 24000 },
          transport: 'json',
          speed: Number.isFinite(Number(speed)) ? Number(speed) : 1,
        },
      },
      tools: [
        {
          type: 'function',
          name: 'send_task',
          description: 'Send a coding, git, test, or file inspection task to the active Cursor Hub agent thread.',
          parameters: {
            type: 'object',
            properties: {
              request: { type: 'string', description: 'The coding or workspace task to run.' },
            },
            required: ['request'],
          },
        },
      ],
    },
  };
}

export class RealtimeVoiceRelay extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map(); // sessionId -> session object
  }

  get(sessionId) {
    return this.sessions.get(sessionId) || null;
  }

  listPublic() {
    return [...this.sessions.values()].map((s) => ({
      id: s.id,
      voiceId: s.voiceId,
      model: s.model,
      language: s.language,
      state: s.state,
      idleSeconds: s.idleSeconds,
      createdAt: s.createdAt,
    }));
  }

  async createSession({ grpcClient, language = 'en', voiceId = 'ara', speed = 1.0, surface = 'desk', wsFactory = null } = {}) {
    const minted = await grpcClient.mintRealtimeVoiceSecret({ surface, language });
    if (!minted.clientSecret) {
      throw new Error('MintRealtimeVoiceSecret returned no clientSecret');
    }
    const id = `rv-${crypto.randomBytes(8).toString('hex')}`;
    const wsUrl = buildRealtimeWsUrl(minted.websocketUrl, minted.model);
    const resolvedVoice = voiceId || minted.voiceId || 'ara';
    const emitter = new EventEmitter();
    const session = {
      id,
      model: minted.model || 'grok-voice-3.0',
      voiceId: resolvedVoice,
      language: normalizeVoiceLanguage(language),
      idleSeconds: minted.idleSeconds || 600,
      websocketUrl: wsUrl,
      state: 'connecting',
      createdAt: Date.now(),
      emitter,
      ws: null,
      bufferedEvents: [],
      idleTimer: null,
    };

    const pushEvent = (evt) => {
      if (session.emitter.listenerCount('event') > 0) {
        session.emitter.emit('event', evt);
      } else {
        session.bufferedEvents.push(evt);
        if (session.bufferedEvents.length > 64) session.bufferedEvents.shift();
      }
    };

    const resetIdleTimer = () => {
      if (session.idleTimer) clearTimeout(session.idleTimer);
      session.idleTimer = setTimeout(() => {
        this.closeSession(id, 'idle_timeout');
      }, Math.min(session.idleSeconds, 1800) * 1000);
      session.idleTimer.unref?.();
    };
    resetIdleTimer();

    const makeWs = wsFactory || ((url, protocols) => new globalThis.WebSocket(url, protocols));
    let ws;
    try {
      ws = makeWs(wsUrl, [`xai-client-secret.${minted.clientSecret}`]);
    } catch (err) {
      clearTimeout(session.idleTimer);
      throw new Error(`Failed to open Realtime WebSocket: ${redactSensitive(err.message)}`);
    }
    session.ws = ws;
    session._pushEvent = pushEvent;
    session._resetIdleTimer = resetIdleTimer;

    ws.addEventListener('open', () => {
      session.state = 'open';
      logger.info('voice', 'xAI Realtime WebSocket connected', { sessionId: id, model: session.model, voiceId: session.voiceId });
      const update = buildSessionUpdatePayload({ voiceId: resolvedVoice, language, speed });
      try { ws.send(JSON.stringify(update)); } catch { /* ignore */ }
      pushEvent({ type: 'session_open', sessionId: id, model: session.model, voiceId: session.voiceId });
    });

    ws.addEventListener('message', (msgEvent) => {
      resetIdleTimer();
      let payload;
      try {
        payload = typeof msgEvent.data === 'string' ? JSON.parse(msgEvent.data) : null;
      } catch {
        return;
      }
      if (!payload || !payload.type) return;
      this._handleUpstreamEvent(session, payload, pushEvent);
    });

    ws.addEventListener('error', () => {
      session.state = 'error';
      pushEvent({
        type: 'error',
        error: 'xAI Realtime WebSocket error (check network access or DNS for api.x.ai).',
      });
    });

    ws.addEventListener('close', (ev) => {
      session.state = 'closed';
      if (session.idleTimer) clearTimeout(session.idleTimer);
      pushEvent({ type: 'session_closed', code: ev?.code || 1000, reason: redactSensitive(ev?.reason || '') });
      this.sessions.delete(id);
    });

    this.sessions.set(id, session);
    return {
      id: session.id,
      model: session.model,
      voiceId: session.voiceId,
      language: session.language,
      idleSeconds: session.idleSeconds,
      websocketHost: (() => {
        try { return new URL(wsUrl).host; } catch { return 'api.x.ai'; }
      })(),
      hasClientSecret: true, // NEVER expose actual secret string to client
    };
  }

  _handleUpstreamEvent(session, ev, pushEvent) {
    switch (ev.type) {
      case 'session.created':
      case 'session.updated':
      case 'conversation.created':
      case 'input_audio_buffer.speech_started':
      case 'input_audio_buffer.speech_stopped':
      case 'input_audio_buffer.committed':
      case 'response.created':
      case 'response.output_audio_transcript.done':
      case 'response.output_audio.done':
      case 'response.done':
        pushEvent({ type: ev.type });
        break;
      case 'conversation.item.input_audio_transcription.updated':
        pushEvent({ type: 'user_transcript_delta', text: ev.delta || ev.transcript || '' });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        pushEvent({ type: 'user_transcript_done', text: ev.transcript || '' });
        break;
      case 'response.output_audio_transcript.delta':
        pushEvent({ type: 'assistant_transcript_delta', text: ev.delta || '' });
        break;
      case 'response.audio.delta':
        pushEvent({ type: 'audio_delta', audio: ev.delta || '', sampleRate: 24000 });
        break;
      case 'response.function_call_arguments.done':
        pushEvent({
          type: 'tool_call',
          callId: ev.call_id || '',
          name: ev.name || '',
          arguments: ev.arguments || '{}',
        });
        break;
      case 'error':
        pushEvent({
          type: 'error',
          error: redactSensitive(ev.error?.message || JSON.stringify(ev.error || 'Realtime error')),
        });
        break;
      default:
        break;
    }
  }

  sendAudioChunk(sessionId, pcm16Base64) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.ws || s.ws.readyState !== 1) return false;
    s._resetIdleTimer();
    s.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: String(pcm16Base64 || '') }));
    return true;
  }

  sendTextTurn(sessionId, text) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.ws || s.ws.readyState !== 1) return false;
    s._resetIdleTimer();
    s.ws.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: String(text || '') }],
        },
      })
    );
    s.ws.send(JSON.stringify({ type: 'response.create' }));
    return true;
  }

  sendToolOutput(sessionId, callId, output) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.ws || s.ws.readyState !== 1) return false;
    s._resetIdleTimer();
    s.ws.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: String(callId || ''),
          output: typeof output === 'string' ? output : JSON.stringify(output ?? ''),
        },
      })
    );
    s.ws.send(JSON.stringify({ type: 'response.create' }));
    return true;
  }

  interrupt(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.ws || s.ws.readyState !== 1) return false;
    s._resetIdleTimer();
    s.ws.send(JSON.stringify({ type: 'response.cancel' }));
    return true;
  }

  closeSession(sessionId, reason = 'user_ended') {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    if (s.idleTimer) clearTimeout(s.idleTimer);
    s.state = 'closed';
    s._pushEvent?.({ type: 'session_closed', reason });
    try { s.ws?.close(); } catch { /* ignore */ }
    this.sessions.delete(sessionId);
    return true;
  }

  closeAll() {
    for (const id of [...this.sessions.keys()]) {
      this.closeSession(id, 'server_shutdown');
    }
  }
}

export const realtimeVoiceRelay = new RealtimeVoiceRelay();
