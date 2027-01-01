// Zero-dependency Voice Dictation (F5) and Two-Way Live Voice Mode (F6)
// Cursor gRPC-first:
//   - Dictation: AiService/StreamStt (HTTP/2 Connect-JSON, 16 kHz mono PCM16) -> Browser SpeechRecognition fallback
//   - Live Voice: AiService/MintRealtimeVoiceSecret -> server-side xAI Realtime WS relay (grok-voice-3.0, 24 kHz PCM16)
//                 -> Browser SpeechRecognition + AiService/TextToSpeech (or speechSynthesis) / Simulated Mic fallback

export function stripMarkdownForSpeech(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>*\-\d.]+\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

export function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function listSpeechVoices() {
  if (!('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices() || [];
}

function downsampleToPcm16Base64(float32Samples, inputRate, targetRate) {
  let samples = float32Samples;
  if (inputRate !== targetRate && inputRate > 0) {
    const ratio = inputRate / targetRate;
    const outLen = Math.max(1, Math.round(float32Samples.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(float32Samples.length - 1, i0 + 1);
      const frac = idx - i0;
      resampled[i] = float32Samples[i0] * (1 - frac) + float32Samples[i1] * frac;
    }
    samples = resampled;
  }
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64Pcm16ToFloat32(b64) {
  const bin = atob(b64);
  const len = bin.length >> 1;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let val = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (val >= 0x8000) val -= 0x10000;
    out[i] = val / 0x8000;
  }
  return out;
}

export class VoiceController {
  constructor(callbacks) {
    // { getConfig, getComposerValue, onTranscript, onLivePrompt, onLiveToolCall, onLevel, onStateChange, onToast }
    this.cb = callbacks;
    this.dictating = false;
    this.liveActive = false;
    this.muted = false;
    this.liveStatus = 'idle'; // idle | listening | thinking | speaking | muted | simulated
    this.transport = 'idle'; // idle | cursor-stream-stt | cursor-realtime-ws | cursor-tts | browser-speech | simulated
    this.voiceId = 'ara';
    this.simulatedMic = false;
    this.recognition = null;
    this.audioCtx = null;
    this.playCtx = null;
    this.nextPlayTime = 0;
    this.mediaStream = null;
    this.analyser = null;
    this.scriptNode = null;
    this.rafId = null;
    this.pcmChunks = [];
    this.realtimeSessionId = null;
    this.realtimeEventSource = null;
    this.activeAudioEl = null;
    this.lastTranscript = '';
    this.lastBackendStatus = null;
  }

  getState() {
    return {
      dictating: this.dictating,
      liveActive: this.liveActive,
      muted: this.muted,
      liveStatus: this.liveStatus,
      transport: this.transport,
      voiceId: this.voiceId,
      simulatedMic: this.simulatedMic,
      realtimeSessionId: this.realtimeSessionId,
      lastTranscript: this.lastTranscript,
      supported: Boolean(getSpeechRecognitionCtor() || navigator.mediaDevices?.getUserMedia),
      ttsSupported: 'speechSynthesis' in window,
    };
  }

  _emit() {
    this.cb.onStateChange?.(this.getState());
  }

  _setLiveStatus(status, transcript = null, transport = null) {
    this.liveStatus = status;
    if (transcript !== null) this.lastTranscript = transcript;
    if (transport !== null) this.transport = transport;
    this._emit();
  }

  async fetchVoiceStatus() {
    try {
      const res = await fetch('/api/voice/status', { credentials: 'same-origin' });
      if (!res.ok) return null;
      const data = await res.json();
      this.lastBackendStatus = data;
      if (data.voiceId) this.voiceId = data.voiceId;
      return data;
    } catch {
      return null;
    }
  }

  async _startMicCapture({ targetRate = 16000, onPcmChunk = null } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        const src = this.audioCtx.createMediaStreamSource(this.mediaStream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 64;
        src.connect(this.analyser);
        const data = new Uint8Array(this.analyser.frequencyBinCount);
        const tick = () => {
          if (!this.analyser) return;
          this.analyser.getByteFrequencyData(data);
          this.cb.onLevel?.(data);
          this.rafId = requestAnimationFrame(tick);
        };
        tick();

        if (onPcmChunk && typeof this.audioCtx.createScriptProcessor === 'function') {
          this.scriptNode = this.audioCtx.createScriptProcessor(4096, 1, 1);
          const inRate = this.audioCtx.sampleRate || 48000;
          this.scriptNode.onaudioprocess = (ev) => {
            if (this.muted || this.liveStatus === 'speaking') return;
            const input = ev.inputBuffer.getChannelData(0);
            const b64 = downsampleToPcm16Base64(input, inRate, targetRate);
            onPcmChunk(b64);
          };
          src.connect(this.scriptNode);
          this.scriptNode.connect(this.audioCtx.destination);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  _stopMicCapture() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.scriptNode) {
      try { this.scriptNode.disconnect(); } catch { /* ignore */ }
      this.scriptNode.onaudioprocess = null;
      this.scriptNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
  }

  _playPcm24kChunk(b64) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.playCtx) {
        this.playCtx = new AudioCtx({ sampleRate: 24000 });
        this.nextPlayTime = this.playCtx.currentTime;
      }
      const samples = base64Pcm16ToFloat32(b64);
      const buffer = this.playCtx.createBuffer(1, samples.length, 24000);
      buffer.getChannelData(0).set(samples);
      const src = this.playCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.playCtx.destination);
      const startAt = Math.max(this.playCtx.currentTime, this.nextPlayTime);
      src.start(startAt);
      this.nextPlayTime = startAt + buffer.duration;
    } catch { /* ignore */ }
  }

  _stopAudioPlayback() {
    if (this.activeAudioEl) {
      try { this.activeAudioEl.pause(); } catch { /* ignore */ }
      this.activeAudioEl = null;
    }
    if (this.playCtx) {
      this.playCtx.close().catch(() => {});
      this.playCtx = null;
      this.nextPlayTime = 0;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  _createRecognition(continuous) {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return null;
    const cfg = this.cb.getConfig?.() || {};
    const rec = new Ctor();
    rec.lang = cfg.voiceLang || 'en-US';
    rec.interimResults = true;
    rec.continuous = continuous;
    return rec;
  }

  async toggleDictate() {
    if (this.dictating) {
      await this.stopDictate();
    } else {
      await this.startDictate();
    }
  }

  async startDictate() {
    if (this.liveActive) this.stopLive();
    const cfg = this.cb.getConfig?.() || {};
    const backendPref = cfg.voiceBackend || 'auto';
    const status = backendPref !== 'browser' ? await this.fetchVoiceStatus() : null;
    const useCursorStt = backendPref !== 'browser' && Boolean(status?.authenticated);

    if (useCursorStt) {
      this.pcmChunks = [];
      const hasMic = await this._startMicCapture({
        targetRate: 16000,
        onPcmChunk: (b64) => {
          if (this.pcmChunks.length < 300) this.pcmChunks.push(b64);
        },
      });
      if (hasMic) {
        this.dictating = true;
        this.transport = 'cursor-stream-stt';
        this.lastTranscript = 'Recording PCM16 (16 kHz) for Cursor AiService/StreamStt… press F5 to stop & transcribe.';
        this.cb.onToast?.('Recording for Cursor StreamStt (press F5 again to transcribe)', 'ok');
        this._emit();
        return true;
      }
      this.cb.onToast?.('Microphone unavailable for StreamStt — trying Browser Speech fallback.', 'warn');
    }

    return this._startBrowserDictate();
  }

  _startBrowserDictate() {
    const rec = this._createRecognition(true);
    if (!rec) {
      this.cb.onToast?.('No Cursor auth token or Web Speech dictation available — connect Cursor auth or use Chrome/Safari on macOS.', 'warn');
      return false;
    }
    this.recognition = rec;
    this.dictating = true;
    this.transport = 'browser-speech';
    let baseText = this.cb.getComposerValue?.() || '';
    if (baseText && !baseText.endsWith(' ')) baseText += ' ';

    rec.onresult = (ev) => {
      let interim = '';
      let finalChunk = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) finalChunk += res[0].transcript;
        else interim += res[0].transcript;
      }
      if (finalChunk) baseText += finalChunk.trim() + ' ';
      this.lastTranscript = (finalChunk || interim).trim();
      this.cb.onTranscript?.((baseText + interim).trimStart(), Boolean(finalChunk));
      this._emit();
    };

    rec.onerror = (ev) => {
      this.cb.onToast?.(`Microphone dictation: ${ev.error}`, 'err');
      this.stopDictate();
    };

    rec.onend = () => {
      this.dictating = false;
      this.recognition = null;
      this._emit();
    };

    try {
      rec.start();
      this._emit();
      return true;
    } catch (err) {
      this.dictating = false;
      this.recognition = null;
      this.cb.onToast?.(`Could not start microphone: ${err.message}`, 'err');
      this._emit();
      return false;
    }
  }

  async stopDictate() {
    if (this.transport === 'cursor-stream-stt') {
      const chunks = this.pcmChunks.slice();
      this.pcmChunks = [];
      this._stopMicCapture();
      this.dictating = false;
      if (!chunks.length) {
        this.transport = 'idle';
        this.cb.onToast?.('No audio captured for StreamStt — try speaking for at least 1 second.', 'warn');
        this._emit();
        return;
      }
      this._emit();
      const cfg = this.cb.getConfig?.() || {};
      try {
        const res = await fetch('/api/voice/stream-stt', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chunks, language: cfg.voiceLang || 'en-US' }),
        });
        const data = await res.json();
        if (!res.ok || !data.live) {
          this.cb.onToast?.(`Cursor StreamStt fallback: ${data.error || 'RPC failed'}`, 'warn');
          return;
        }
        const existing = (this.cb.getComposerValue?.() || '').trim();
        const combined = [existing, (data.text || '').trim()].filter(Boolean).join(' ');
        this.lastTranscript = data.text || '';
        this.cb.onTranscript?.(combined, true);
        this.cb.onToast?.(`Transcribed via Cursor AiService/StreamStt`, 'ok');
      } catch (err) {
        this.cb.onToast?.(`StreamStt error: ${err.message}`, 'err');
      } finally {
        this.transport = 'idle';
        this._emit();
      }
      return;
    }

    if (this.recognition) {
      try { this.recognition.stop(); } catch { /* ignore */ }
      this.recognition = null;
    }
    this._stopMicCapture();
    this.dictating = false;
    this.transport = 'idle';
    this._emit();
  }

  async toggleLive() {
    if (this.liveActive) {
      this.stopLive();
    } else {
      await this.startLive();
    }
  }

  async startLive() {
    if (this.dictating) await this.stopDictate();
    this.liveActive = true;
    this.muted = false;
    this.simulatedMic = false;
    this._setLiveStatus('listening', 'Checking Cursor Voice gRPC status…', 'idle');

    const cfg = this.cb.getConfig?.() || {};
    const backendPref = cfg.voiceBackend || 'auto';

    if (backendPref !== 'browser') {
      const status = await this.fetchVoiceStatus();
      if (status?.authenticated) {
        try {
          const res = await fetch('/api/voice/realtime/start', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              language: cfg.voiceLang || 'en-US',
              voiceId: cfg.voiceId || status.voiceId || 'ara',
              speed: Number(cfg.voiceRate || 1.0),
              surface: 'desk',
            }),
          });
          const data = await res.json();
          if (res.ok && data.live && data.session?.id) {
            this.realtimeSessionId = data.session.id;
            this.voiceId = data.session.voiceId || this.voiceId;
            this._attachRealtimeSse(data.session.id);
            const hasMic = await this._startMicCapture({
              targetRate: 24000,
              onPcmChunk: (b64) => {
                if (!this.realtimeSessionId || this.muted) return;
                fetch(`/api/voice/realtime/${encodeURIComponent(this.realtimeSessionId)}/audio`, {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ pcm16Base64: b64 }),
                }).catch(() => {});
              },
            });
            this.simulatedMic = !hasMic;
            this._setLiveStatus(
              hasMic ? 'listening' : 'simulated',
              hasMic
                ? `Connected to Grok Voice (${data.session.model}, ${this.voiceId}) via MintRealtimeVoiceSecret.`
                : `Connected to Grok Voice relay (${data.session.model}) — no mic detected; use typed turn or Simulate.`,
              'cursor-realtime-ws'
            );
            return true;
          }
          if (backendPref === 'cursor-grpc') {
            this.simulatedMic = true;
            this._setLiveStatus('simulated', `Cursor Realtime gRPC unavailable: ${data.error || 'Unknown error'}`, 'simulated');
            return true;
          }
        } catch (err) {
          if (backendPref === 'cursor-grpc') {
            this.simulatedMic = true;
            this._setLiveStatus('simulated', `Cursor Realtime gRPC error: ${err.message}`, 'simulated');
            return true;
          }
        }
      }
    }

    // Fallback: Browser SpeechRecognition + TTS (or Simulated Mic)
    const hasMic = await this._startMicCapture({ targetRate: 16000 });
    const rec = this._createRecognition(true);

    if (!rec || !hasMic) {
      this.simulatedMic = true;
      this._setLiveStatus(
        'simulated',
        'No Cursor auth token or live mic detected. Ready for typed Live Voice turns or click Simulate.',
        'simulated'
      );
      return true;
    }

    this.recognition = rec;
    rec.onresult = (ev) => {
      if (this.muted || this.liveStatus === 'speaking') return;
      let interim = '';
      let finalChunk = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) finalChunk += res[0].transcript;
        else interim += res[0].transcript;
      }
      if (interim) this._setLiveStatus('listening', interim.trim(), 'browser-speech');
      if (finalChunk.trim()) {
        this._setLiveStatus('thinking', finalChunk.trim(), 'browser-speech');
        this.cb.onLivePrompt?.(finalChunk.trim());
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        this.simulatedMic = true;
        this._setLiveStatus('simulated', 'Microphone permission denied — using simulated voice mode.', 'simulated');
      }
    };

    rec.onend = () => {
      if (this.liveActive && !this.muted && !this.simulatedMic && !this.realtimeSessionId) {
        try { rec.start(); } catch { /* ignore */ }
      }
    };

    try {
      rec.start();
      this._setLiveStatus('listening', 'Listening via Browser Speech (add Cursor token for grok-voice-3.0 gRPC).', 'browser-speech');
    } catch {
      this.simulatedMic = true;
      this._setLiveStatus('simulated', 'Speech recognition busy — ready for simulated voice turn.', 'simulated');
    }
    return true;
  }

  _attachRealtimeSse(sessionId) {
    if (this.realtimeEventSource) {
      this.realtimeEventSource.close();
      this.realtimeEventSource = null;
    }
    const es = new EventSource(`/api/voice/realtime/${encodeURIComponent(sessionId)}/events`);
    this.realtimeEventSource = es;
    let assistantTranscript = '';

    es.addEventListener('voice', async (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      switch (data.type) {
        case 'input_audio_buffer.speech_started':
          this._setLiveStatus('listening', 'Hearing speech…', 'cursor-realtime-ws');
          break;
        case 'user_transcript_delta':
          if (data.text) this._setLiveStatus('listening', data.text, 'cursor-realtime-ws');
          break;
        case 'user_transcript_done':
          if (data.text) this._setLiveStatus('thinking', data.text, 'cursor-realtime-ws');
          break;
        case 'assistant_transcript_delta':
          assistantTranscript += data.text || '';
          this._setLiveStatus('speaking', assistantTranscript.slice(-140), 'cursor-realtime-ws');
          break;
        case 'response.output_audio_transcript.done':
          assistantTranscript = '';
          break;
        case 'audio_delta':
          if (data.audio) this._playPcm24kChunk(data.audio);
          break;
        case 'response.done':
          if (this.liveActive) {
            this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening', 'Ready — speak naturally.', 'cursor-realtime-ws');
          }
          break;
        case 'tool_call': {
          if (data.name === 'send_task') {
            let reqText = '';
            try { reqText = JSON.parse(data.arguments || '{}').request || ''; } catch { reqText = data.arguments || ''; }
            this._setLiveStatus('thinking', `Running task: ${reqText}`, 'cursor-realtime-ws');
            const out = await this.cb.onLiveToolCall?.({ callId: data.callId, request: reqText });
            if (this.realtimeSessionId) {
              fetch(`/api/voice/realtime/${encodeURIComponent(this.realtimeSessionId)}/tool-output`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ callId: data.callId, output: out || 'Task completed.' }),
              }).catch(() => {});
            }
          }
          break;
        }
        case 'error':
          this.cb.onToast?.(`Realtime voice error: ${data.error}`, 'err');
          break;
        case 'session_closed':
          if (this.realtimeSessionId === sessionId) {
            this.realtimeSessionId = null;
            es.close();
            this.realtimeEventSource = null;
            if (this.liveActive) {
              this.simulatedMic = true;
              this._setLiveStatus('simulated', 'Realtime session closed — click End or restart Live.', 'simulated');
            }
          }
          break;
        default:
          break;
      }
    });
  }

  toggleMute() {
    if (!this.liveActive) return;
    this.muted = !this.muted;
    if (this.muted) {
      if (this.recognition) {
        try { this.recognition.stop(); } catch { /* ignore */ }
      }
      this._setLiveStatus('muted', 'Microphone muted');
    } else if (this.simulatedMic) {
      this._setLiveStatus('simulated', 'Ready for simulated voice turn.');
    } else if (this.realtimeSessionId) {
      this._setLiveStatus('listening', 'Listening via Grok Voice…', 'cursor-realtime-ws');
    } else {
      try { this.recognition?.start(); } catch { /* ignore */ }
      this._setLiveStatus('listening', 'Listening…');
    }
  }

  interruptSpeech() {
    this._stopAudioPlayback();
    if (this.realtimeSessionId) {
      fetch(`/api/voice/realtime/${encodeURIComponent(this.realtimeSessionId)}/interrupt`, {
        method: 'POST',
        credentials: 'same-origin',
      }).catch(() => {});
    }
    if (this.liveActive) {
      this._setLiveStatus(
        this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening',
        'Interrupted — listening…'
      );
    }
  }

  async sendRealtimeText(text) {
    if (!this.realtimeSessionId) return false;
    try {
      const res = await fetch(`/api/voice/realtime/${encodeURIComponent(this.realtimeSessionId)}/text`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async speakIfLive(text) {
    if (!this.liveActive || this.realtimeSessionId) return;
    const cfg = this.cb.getConfig?.() || {};
    if (cfg.voiceSpokenReplies === false) {
      this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening');
      return;
    }
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;

    // Optional Cursor AiService/TextToSpeech RPC (Pro-gated; gracefully falls back to browser speechSynthesis)
    if (cfg.voiceBackend !== 'browser' && this.lastBackendStatus?.authenticated) {
      try {
        const res = await fetch('/api/voice/tts', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: clean,
            voiceId: cfg.voiceId || this.voiceId || 'ara',
            language: cfg.voiceLang || 'en-US',
            speed: Number(cfg.voiceRate || 1.0),
          }),
        });
        const data = await res.json();
        if (res.ok && data.live && data.audioBase64) {
          this._stopAudioPlayback();
          const audio = new Audio(`data:${data.mimeType || 'audio/mpeg'};base64,${data.audioBase64}`);
          audio.volume = Math.max(0, Math.min(1, Number(cfg.voiceVolume ?? 0.9)));
          this.activeAudioEl = audio;
          audio.onplay = () => this._setLiveStatus('speaking', clean.slice(0, 120), 'cursor-tts');
          audio.onended = () => {
            if (this.liveActive) this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening', 'Ready — speak or send next prompt.');
          };
          await audio.play();
          return;
        }
        if (data.upgradeRequired) {
          this.cb.onToast?.('Cursor TextToSpeech requires Pro — using browser TTS fallback.', 'warn');
        }
      } catch {
        // fallback below
      }
    }

    if (!('speechSynthesis' in window)) {
      this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.rate = Number(cfg.voiceRate || 1.0);
    utter.volume = Number(cfg.voiceVolume ?? 1.0);
    if (cfg.voiceLang) utter.lang = cfg.voiceLang;
    if (cfg.voiceName) {
      const match = listSpeechVoices().find((v) => v.name === cfg.voiceName);
      if (match) utter.voice = match;
    }
    utter.onstart = () => this._setLiveStatus('speaking', clean.slice(0, 120) + (clean.length > 120 ? '…' : ''));
    utter.onend = () => {
      if (this.liveActive) {
        this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening', 'Ready — speak or send next prompt.');
      }
    };
    utter.onerror = () => {
      if (this.liveActive) {
        this._setLiveStatus(this.muted ? 'muted' : this.simulatedMic ? 'simulated' : 'listening');
      }
    };
    window.speechSynthesis.speak(utter);
  }

  stopLive() {
    this.liveActive = false;
    this.muted = false;
    this.simulatedMic = false;
    if (this.realtimeEventSource) {
      this.realtimeEventSource.close();
      this.realtimeEventSource = null;
    }
    if (this.realtimeSessionId) {
      const sid = this.realtimeSessionId;
      this.realtimeSessionId = null;
      fetch(`/api/voice/realtime/${encodeURIComponent(sid)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      }).catch(() => {});
    }
    if (this.recognition) {
      try { this.recognition.stop(); } catch { /* ignore */ }
      this.recognition = null;
    }
    this._stopAudioPlayback();
    this._stopMicCapture();
    this._setLiveStatus('idle', '', 'idle');
  }
}
