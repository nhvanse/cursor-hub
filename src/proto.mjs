import crypto from 'node:crypto';
import os from 'node:os';
import zlib from 'node:zlib';
import { DEFAULT_CLIENT_VERSION } from './config.mjs';

const URL_SAFE_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// ---------- Jyh cipher checksum & Cursor header profile ----------

export function sha256Hex(input, salt = '') {
  return crypto.createHash('sha256').update(`${input}${salt}`, 'utf8').digest('hex');
}

/**
 * Generate a deterministic UUIDv5 (DNS namespace) from an auth token, matching Cursor desktop.
 */
export function uuidv5Dns(name) {
  const DNS_NAMESPACE = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');
  const hash = crypto.createHash('sha1').update(DNS_NAMESPACE).update(String(name), 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant RFC 4122
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Encode 6 bytes of floor(nowMs / 1e6) with Cursor's Jyh XOR/add rolling cipher + url-safe base64.
 */
export function encodeJyhTimestamp(nowMs = Date.now()) {
  const ts = BigInt(Math.floor(nowMs / 1_000_000));
  const bytes = new Uint8Array(6);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  let t = 165;
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = ((bytes[i] ^ t) + (i % 256)) & 0xff;
    t = bytes[i];
  }

  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += URL_SAFE_B64[a >> 2];
    out += URL_SAFE_B64[((a & 3) << 4) | (b >> 4)];
    if (i + 1 < bytes.length) out += URL_SAFE_B64[((b & 15) << 2) | (c >> 6)];
    if (i + 2 < bytes.length) out += URL_SAFE_B64[c & 63];
  }
  return out;
}

export function generateCursorChecksum(token, machineId = null, nowMs = Date.now()) {
  const mid = machineId || sha256Hex(token || 'anonymous', 'machineId');
  return `${encodeJyhTimestamp(nowMs)}${mid}`;
}

export function normalizeCursorOs(platform = process.platform) {
  if (platform === 'darwin') return 'darwin';
  if (platform === 'win32') return 'win32';
  return 'linux';
}

export function normalizeCursorArch(arch = process.arch) {
  if (arch === 'x64' || arch === 'x86_64') return 'x64';
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64';
  return arch;
}

export function buildCursorHeaders(token, opts = {}) {
  const requestId = opts.requestId || crypto.randomUUID();
  const sessionId = opts.sessionId || uuidv5Dns(token || 'local-session');
  const clientKey = sha256Hex(token || 'local-client');
  const checksum = generateCursorChecksum(token, opts.machineId || null, opts.nowMs || Date.now());
  const timezone = opts.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const host = opts.host || 'api2.cursor.sh';
  const contentType = opts.contentType || 'application/json';

  return {
    authorization: token ? `Bearer ${token}` : '',
    'connect-protocol-version': '1',
    'content-type': contentType,
    'user-agent': 'connect-es/1.6.1',
    'x-amzn-trace-id': `Root=${requestId}`,
    'x-client-key': clientKey,
    'x-cursor-checksum': checksum,
    'x-cursor-client-version': opts.clientVersion || DEFAULT_CLIENT_VERSION,
    'x-cursor-client-type': 'ide',
    'x-cursor-client-os': normalizeCursorOs(),
    'x-cursor-client-arch': normalizeCursorArch(),
    'x-cursor-client-os-version': os.release() || 'unknown',
    'x-cursor-client-device-type': 'desktop',
    'x-cursor-config-version': opts.configVersion || crypto.randomUUID(),
    'x-cursor-timezone': timezone,
    'x-ghost-mode': opts.ghostMode ? 'true' : 'false',
    'x-new-onboarding-completed': 'true',
    'x-request-id': requestId,
    'x-session-id': sessionId,
    host,
  };
}

// ---------- Connect-RPC 5-byte envelope framing ----------
// Flag byte: 0 = raw proto, 1 = gzip proto, 2 = end-stream / raw JSON, 3 = gzip JSON

export function encodeConnectEnvelope(payload, flags = 0) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let body = buf;
  if (flags === 1 || flags === 3) {
    body = zlib.gzipSync(buf);
  }
  const header = Buffer.alloc(5);
  header.writeUInt8(flags, 0);
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

export class ConnectStreamDecoder {
  constructor() {
    this.buffer = Buffer.alloc(0);
  }

  feed(chunk) {
    if (!chunk || chunk.length === 0) return [];
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buffer = Buffer.concat([this.buffer, data]);
    const frames = [];

    while (this.buffer.length >= 5) {
      const flags = this.buffer.readUInt8(0);
      const length = this.buffer.readUInt32BE(1);
      if (this.buffer.length < 5 + length) break;
      const rawPayload = this.buffer.subarray(5, 5 + length);
      this.buffer = this.buffer.subarray(5 + length);

      let payload = Buffer.from(rawPayload);
      let compressed = false;
      if (flags === 1 || flags === 3) {
        compressed = true;
        payload = zlib.gunzipSync(payload);
      }

      const isEndStream = (flags & 0x02) !== 0 && flags === 2;
      let kind = 'proto';
      let json = null;
      if (flags === 2 || flags === 3) {
        try {
          json = JSON.parse(payload.toString('utf8'));
          kind = json && json.error ? 'error' : 'end-stream';
        } catch {
          kind = isEndStream ? 'end-stream' : 'json-raw';
        }
      }
      frames.push({ flags, length, compressed, kind, payload, json });
    }
    return frames;
  }
}

// ---------- Minimal pure-JS Protobuf wire codec ----------

export function encodeVarint(value) {
  let v = BigInt(value);
  if (v < 0n) {
    // 64-bit two's complement
    v = BigInt.asUintN(64, v);
  }
  const bytes = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

export function decodeVarint(buf, offset = 0) {
  let result = 0n;
  let shift = 0n;
  let i = offset;
  while (i < buf.length) {
    const b = buf[i++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: result, nextOffset: i };
    }
    shift += 7n;
    if (shift > 70n) throw new Error('Malformed varint');
  }
  throw new Error('Truncated varint');
}

export function encodeField(fieldNumber, wireType, value) {
  const tag = encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
  if (wireType === 0) {
    return Buffer.concat([tag, encodeVarint(value)]);
  }
  if (wireType === 2) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    return Buffer.concat([tag, encodeVarint(bytes.length), bytes]);
  }
  if (wireType === 5) {
    const f = Buffer.alloc(4);
    f.writeFloatLE(Number(value), 0);
    return Buffer.concat([tag, f]);
  }
  throw new Error(`Unsupported wire type: ${wireType}`);
}

export function decodeWireFields(buf) {
  const fields = [];
  let offset = 0;
  while (offset < buf.length) {
    const tagRes = decodeVarint(buf, offset);
    offset = tagRes.nextOffset;
    const fieldNumber = Number(tagRes.value >> 3n);
    const wireType = Number(tagRes.value & 0x7n);
    if (wireType === 0) {
      const val = decodeVarint(buf, offset);
      offset = val.nextOffset;
      fields.push({ fieldNumber, wireType, value: Number(val.value) });
    } else if (wireType === 2) {
      const lenRes = decodeVarint(buf, offset);
      offset = lenRes.nextOffset;
      const len = Number(lenRes.value);
      const bytes = buf.subarray(offset, offset + len);
      offset += len;
      fields.push({ fieldNumber, wireType, bytes, text: safeUtf8(bytes) });
    } else if (wireType === 1) {
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wireType === 5) {
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      break;
    }
  }
  return fields;
}

function safeUtf8(bytes) {
  const str = bytes.toString('utf8');
  // Heuristic: printable text vs binary sub-message
  let bad = 0;
  for (let i = 0; i < Math.min(str.length, 64); i++) {
    const c = str.charCodeAt(i);
    if (c < 0x09 || (c > 0x0d && c < 0x20)) bad++;
  }
  return bad === 0 ? str : null;
}

/**
 * Encode a Cursor `StreamUnifiedChatRequestWithTools` protobuf payload
 * (matching the reverse-engineered `aiserver.v1.ChatService` schema).
 */
export function encodeUnifiedChatRequest(messages, modelName = 'default', opts = {}) {
  const conversationId = opts.conversationId || crypto.randomUUID();
  const parts = [];
  const messageIds = [];

  for (const m of messages || []) {
    const msgId = m.id || crypto.randomUUID();
    const roleEnum = m.role === 'assistant' ? 2 : 1;
    messageIds.push({ id: msgId, role: roleEnum });
    const inner = [
      encodeField(1, 2, m.content || ''),
      encodeField(2, 0, roleEnum),
      encodeField(13, 2, msgId),
    ];
    if (roleEnum === 1) {
      // chatModeEnum: 1=ask, 2=edit, 3=agent
      inner.push(encodeField(47, 0, opts.chatModeEnum ?? 3));
    }
    parts.push(encodeField(1, 2, Buffer.concat(inner)));
  }

  // Instruction & model metadata
  parts.push(encodeField(2, 0, 1));
  parts.push(encodeField(3, 2, encodeField(1, 2, opts.systemInstruction || '')));
  parts.push(encodeField(4, 0, 1));
  const modelMsg = Buffer.concat([
    encodeField(1, 2, modelName || 'default'),
    encodeField(4, 2, ''),
  ]);
  parts.push(encodeField(5, 2, modelMsg));
  parts.push(encodeField(8, 2, ''));
  parts.push(encodeField(13, 0, 1));
  parts.push(encodeField(19, 0, 1));
  parts.push(encodeField(23, 2, conversationId));
  parts.push(encodeField(27, 0, 0));
  for (const mid of messageIds) {
    parts.push(
      encodeField(
        30,
        2,
        Buffer.concat([encodeField(1, 2, mid.id), encodeField(3, 0, mid.role)])
      )
    );
  }
  parts.push(encodeField(35, 0, 0));
  parts.push(encodeField(38, 0, 0));
  parts.push(encodeField(46, 0, opts.chatModeEnum ?? 3));

  const payload = Buffer.concat(parts);
  return opts.wrapEnvelope === false ? payload : encodeConnectEnvelope(payload, 0);
}

/**
 * Extract readable assistant text deltas from a decoded protobuf chunk.
 */
export function extractChatTextFromProto(payload) {
  const top = decodeWireFields(payload);
  const texts = [];
  for (const f of top) {
    if (f.wireType === 2 && f.bytes) {
      if (f.fieldNumber === 1) {
        // StreamUnifiedChatResponse text field may be nested or direct string
        const nested = decodeWireFields(f.bytes);
        const direct = nested.find((n) => n.fieldNumber === 1 && n.wireType === 2 && n.text);
        if (direct && direct.text) {
          texts.push(direct.text);
        } else if (f.text) {
          texts.push(f.text);
        }
      } else if (f.fieldNumber === 2 && f.text) {
        texts.push(f.text);
      }
    }
  }
  return texts.join('');
}

// ---------- Cursor Voice RPC codecs (`aiserver.v1.AiService`) ----------

/**
 * Normalize locale strings like "en-US" or "vi-VN" to Cursor's short language code ("en", "vi").
 */
export function normalizeVoiceLanguage(lang = 'en') {
  const clean = String(lang || 'en').trim().toLowerCase();
  if (!clean) return 'en';
  return clean.split(/[-_]/)[0] || 'en';
}

/**
 * Build Connect-JSON 5-byte enveloped frames for `AiService/StreamStt`:
 *   1. `{"config":{"language":"en"}}` (flags=0x00)
 *   2. `{"audio":{"pcm16":"<base64>"}}` x N (flags=0x00)
 *   3. `{"control":{"type":"TYPE_STOP"}}` (flags=0x00)
 *   4. `{}` end-stream frame (flags=0x02)
 */
export function encodeStreamSttFrames(pcm16Base64Chunks = [], language = 'en') {
  const lang = normalizeVoiceLanguage(language);
  const frames = [
    encodeConnectEnvelope(Buffer.from(JSON.stringify({ config: { language: lang } }), 'utf8'), 0x00),
  ];
  for (const chunk of pcm16Base64Chunks || []) {
    if (!chunk) continue;
    frames.push(
      encodeConnectEnvelope(Buffer.from(JSON.stringify({ audio: { pcm16: String(chunk) } }), 'utf8'), 0x00)
    );
  }
  frames.push(
    encodeConnectEnvelope(Buffer.from(JSON.stringify({ control: { type: 'TYPE_STOP' } }), 'utf8'), 0x00)
  );
  frames.push(encodeConnectEnvelope(Buffer.from('{}', 'utf8'), 0x02));
  return frames;
}

/**
 * Encode `aiserver.v1.TranscribeAudioRequest`:
 *   bytes audio = 1; string mime_type = 2; optional string language = 3;
 */
export function encodeTranscribeAudioRequest(audioBuf, mimeType = 'audio/wav', language = null) {
  const bytes = Buffer.isBuffer(audioBuf) ? audioBuf : Buffer.from(audioBuf || []);
  const parts = [
    encodeField(1, 2, bytes),
    encodeField(2, 2, String(mimeType || 'audio/wav')),
  ];
  if (language) {
    parts.push(encodeField(3, 2, normalizeVoiceLanguage(language)));
  }
  return Buffer.concat(parts);
}

/**
 * Decode `aiserver.v1.TranscribeAudioResponse`:
 *   string text = 1; int64 transcription_time_ms = 2;
 */
export function decodeTranscribeAudioResponse(payload) {
  const fields = decodeWireFields(Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []));
  let text = '';
  let transcriptionTimeMs = 0;
  for (const f of fields) {
    if (f.fieldNumber === 1 && f.wireType === 2 && f.bytes) {
      text = f.bytes.toString('utf8');
    } else if (f.fieldNumber === 2 && f.wireType === 0) {
      transcriptionTimeMs = f.value;
    }
  }
  return { text, transcriptionTimeMs };
}

/**
 * Encode `aiserver.v1.TextToSpeechRequest`:
 *   string text = 1; optional string voice_id = 2; optional string language = 3;
 *   optional float speed = 4; optional bool with_timestamps = 5;
 */
export function encodeTextToSpeechRequest(text, opts = {}) {
  const parts = [encodeField(1, 2, String(text || ''))];
  if (opts.voiceId) parts.push(encodeField(2, 2, String(opts.voiceId)));
  if (opts.language) parts.push(encodeField(3, 2, normalizeVoiceLanguage(opts.language)));
  if (opts.speed != null && Number.isFinite(Number(opts.speed))) {
    parts.push(encodeField(4, 5, Number(opts.speed)));
  }
  if (opts.withTimestamps != null) {
    parts.push(encodeField(5, 0, opts.withTimestamps ? 1 : 0));
  }
  return Buffer.concat(parts);
}

/**
 * Decode `aiserver.v1.TextToSpeechResponse`:
 *   bytes audio = 1; string mime_type = 2; int64 synthesis_time_ms = 3;
 *   repeated int32 char_start_ms = 4; repeated int32 char_end_ms = 5;
 */
export function decodeTextToSpeechResponse(payload) {
  const fields = decodeWireFields(Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []));
  let audio = Buffer.alloc(0);
  let mimeType = 'audio/mpeg';
  let synthesisTimeMs = 0;
  for (const f of fields) {
    if (f.fieldNumber === 1 && f.wireType === 2 && f.bytes) {
      audio = Buffer.from(f.bytes);
    } else if (f.fieldNumber === 2 && f.wireType === 2 && f.bytes) {
      mimeType = f.bytes.toString('utf8');
    } else if (f.fieldNumber === 3 && f.wireType === 0) {
      synthesisTimeMs = f.value;
    }
  }
  return { audio, mimeType, synthesisTimeMs };
}

