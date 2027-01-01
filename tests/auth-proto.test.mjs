import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptCursorSafeStorage,
  encryptCursorSafeStorage,
  decodeJwtClaims,
  normalizeCursorToken,
  SAFE_STORAGE_PREFIX,
} from '../src/auth.mjs';
import { redactSensitive, maskSecret } from '../src/config.mjs';
import {
  ConnectStreamDecoder,
  buildCursorHeaders,
  decodeTextToSpeechResponse,
  decodeTranscribeAudioResponse,
  decodeWireFields,
  encodeConnectEnvelope,
  encodeField,
  encodeStreamSttFrames,
  encodeTextToSpeechRequest,
  encodeTranscribeAudioRequest,
  encodeUnifiedChatRequest,
  encodeVarint,
  extractChatTextFromProto,
  generateCursorChecksum,
  normalizeVoiceLanguage,
  uuidv5Dns,
} from '../src/proto.mjs';
import { buildRealtimeWsUrl, buildSessionUpdatePayload } from '../src/realtime-voice.mjs';
import { normalizeUsageResponse } from '../src/grpc-client.mjs';
import { buildCliArgs, isUnifiedGrokVersion, parseCliModelsOutput, parseStreamJsonEvent } from '../src/cli-adapter.mjs';
import { computeNextCronRun, normalizeScheduleInput, parseCronExpression, parseIntervalMs } from '../src/scheduler.mjs';
import { parseBridgeReadyLine, READY_LINE_PREFIX } from '../src/sdk-bridge.mjs';

test('Cursor Safe Storage v10/v11 roundtrip on macOS (1003 iters) and Linux (1 iter)', () => {
  const sampleJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyIsImVtYWlsIjoiZGV2QGV4YW1wbGUuY29tIiwiZXhwIjo0MTAyNDQ0ODAwfQ.sig';
  const encMac = encryptCursorSafeStorage(sampleJwt, 'mac-keychain-secret', 'darwin', 'v10');
  assert.ok(encMac.startsWith(SAFE_STORAGE_PREFIX));
  assert.equal(decryptCursorSafeStorage(encMac, 'mac-keychain-secret', 'darwin'), sampleJwt);

  const encLinux = encryptCursorSafeStorage(sampleJwt, 'libsecret-pw', 'linux', 'v11');
  assert.equal(decryptCursorSafeStorage(encLinux, 'libsecret-pw', 'linux'), sampleJwt);

  assert.throws(() => decryptCursorSafeStorage(encMac, 'wrong-password', 'darwin'));
});

test('JWT normalization, claims decoding, and secret redaction', () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ sub: 'auth0|99', email: 'test@grok.dev', exp })).toString('base64url');
  const fakeJwt = `eyJhbGciOiJSUzI1NiJ9.${payload}.signaturepart`;
  const wrapped = `user_01ABC::${fakeJwt}`;
  assert.equal(normalizeCursorToken(wrapped), fakeJwt);

  const claims = decodeJwtClaims(wrapped);
  assert.equal(claims.email, 'test@grok.dev');
  assert.equal(claims.isExpired, false);
  assert.ok(claims.expiresInSec > 3500);

  const redacted = redactSensitive(
    `Open http://127.0.0.1:4400/#t=supersecret123 Bearer ${fakeJwt} {"accessToken":"tok999"} crsr_1234567890abcdef --csrf_token=abc123`
  );
  assert.ok(!redacted.includes('supersecret123'));
  assert.ok(!redacted.includes(fakeJwt));
  assert.ok(!redacted.includes('tok999'));
  assert.ok(!redacted.includes('crsr_1234567890abcdef'));
  assert.ok(!redacted.includes('abc123'));
  assert.ok(maskSecret(wrapped).includes('…'));
});

test('Jyh checksum, Cursor headers, and Connect 5-byte envelope framing', () => {
  const cs = generateCursorChecksum('tok', 'machine-xyz', 1735700000000);
  assert.ok(cs.endsWith('machine-xyz'));
  assert.equal(cs.length, 8 + 'machine-xyz'.length);

  const headers = buildCursorHeaders('tok-abc', { machineId: 'mid-1' });
  assert.equal(headers.authorization, 'Bearer tok-abc');
  assert.equal(headers['connect-protocol-version'], '1');
  assert.equal(headers['x-session-id'], uuidv5Dns('tok-abc'));
  assert.ok(headers['x-amzn-trace-id'].startsWith('Root='));

  // Raw + Gzip + chunked split decoding
  const f0 = encodeConnectEnvelope(Buffer.from('hello-proto'), 0);
  const f1 = encodeConnectEnvelope(Buffer.from('compressed-data-payload'), 1);
  const f2 = encodeConnectEnvelope(Buffer.from(JSON.stringify({ error: { code: 'unauthenticated' } })), 2);
  const f3 = encodeConnectEnvelope(Buffer.from(JSON.stringify({ ok: true })), 3);
  const combined = Buffer.concat([f0, f1, f2, f3]);

  const dec = new ConnectStreamDecoder();
  const out = [];
  // Feed 3 bytes at a time to stress-test framing reassembly
  for (let i = 0; i < combined.length; i += 3) {
    out.push(...dec.feed(combined.subarray(i, i + 3)));
  }
  assert.equal(out.length, 4);
  assert.equal(out[0].payload.toString('utf8'), 'hello-proto');
  assert.equal(out[1].compressed, true);
  assert.equal(out[1].payload.toString('utf8'), 'compressed-data-payload');
  assert.equal(out[2].kind, 'error');
  assert.equal(out[3].kind, 'end-stream');
  assert.equal(out[3].json.ok, true);
});

test('Protobuf wire encoder/decoder and unified chat request', () => {
  const req = encodeUnifiedChatRequest([{ role: 'user', content: 'Hello Cursor' }], 'grok-4.7');
  assert.equal(req.readUInt8(0), 0); // raw proto flag
  const len = req.readUInt32BE(1);
  assert.equal(req.length, 5 + len);
  const fields = decodeWireFields(req.subarray(5));
  assert.ok(fields.some((f) => f.fieldNumber === 1 && f.wireType === 2)); // messages
  assert.ok(fields.some((f) => f.fieldNumber === 5 && f.wireType === 2)); // model
  assert.ok(fields.some((f) => f.fieldNumber === 23 && f.wireType === 2)); // conversationId

  // Fake response chunk with nested text
  const inner = encodeField(1, 2, 'Streamed reply!');
  const outer = encodeField(1, 2, inner);
  assert.equal(extractChatTextFromProto(outer), 'Streamed reply!');
  assert.ok(encodeVarint(300).length === 2);
});

test('Usage normalizer handles % pools cleanly without bonusSpend inflation', () => {
  const raw = {
    billingCycleStart: String(Date.now() - 5 * 86_400_000),
    billingCycleEnd: String(Date.now() + 25 * 86_400_000),
    planUsage: {
      autoPercentUsed: 34.58,
      apiPercentUsed: 4.68,
      totalPercentUsed: 20.1,
      includedSpend: 2000,
      bonusSpend: 3717,
      totalSpend: 5717,
      limit: 2000,
      remaining: 0,
    },
    spendLimitUsage: {
      individualLimit: 10000,
      individualRemaining: 8500,
    },
  };
  const norm = normalizeUsageResponse(raw, { planName: 'Pro+', price: 60 });
  assert.equal(norm.isPercentageBased, true);
  assert.equal(norm.pools.length, 2);
  assert.equal(norm.pools[0].percentUsed, 34.58);
  assert.equal(norm.pools[1].percentLeft, 95.32);
  assert.equal(norm.onDemand.usedDollars, 15);
  assert.equal(norm.onDemand.limitDollars, 100);
});

test('CLI stream-json intercepts fabricated AskQuestion skip & SDK bridge ready line', () => {
  const fake = JSON.stringify({
    type: 'tool_call',
    result: 'Questions skipped by the user, continue with the information you already have',
  });
  const parsed = parseStreamJsonEvent(fake);
  assert.equal(parsed.isError, true);
  assert.equal(parsed.errorCode, 'no_input_surface');

  const ready = parseBridgeReadyLine(
    `${READY_LINE_PREFIX}${JSON.stringify({ schemaVersion: 1, transport: 'tcp', protocol: 'connect', host: '127.0.0.1', port: 49152 })}`
  );
  assert.equal(ready.url, 'http://127.0.0.1:49152');
});

test('Cursor Voice gRPC codecs (StreamStt, TranscribeAudio, TextToSpeech), realtime payload, and secret redaction', () => {
  // Language normalization
  assert.equal(normalizeVoiceLanguage('vi-VN'), 'vi');
  assert.equal(normalizeVoiceLanguage('en-US'), 'en');

  // StreamStt 5-byte Connect-JSON envelope sequence
  const frames = encodeStreamSttFrames(['PCMCHUNK1', 'PCMCHUNK2'], 'vi-VN');
  assert.equal(frames.length, 5); // config + 2 audio + TYPE_STOP + end-stream
  const dec = new ConnectStreamDecoder();
  const decoded = dec.feed(Buffer.concat(frames));
  assert.equal(decoded.length, 5);
  assert.equal(decoded[0].flags, 0x00);
  assert.deepEqual(JSON.parse(decoded[0].payload.toString('utf8')), { config: { language: 'vi' } });
  assert.deepEqual(JSON.parse(decoded[1].payload.toString('utf8')), { audio: { pcm16: 'PCMCHUNK1' } });
  assert.deepEqual(JSON.parse(decoded[2].payload.toString('utf8')), { audio: { pcm16: 'PCMCHUNK2' } });
  assert.deepEqual(JSON.parse(decoded[3].payload.toString('utf8')), { control: { type: 'TYPE_STOP' } });
  assert.equal(decoded[4].flags, 0x02);
  assert.equal(decoded[4].kind, 'end-stream');

  // TranscribeAudio protobuf encode/decode
  const trReq = encodeTranscribeAudioRequest(Buffer.from('RIFFWAVE'), 'audio/wav', 'en-US');
  const trFields = decodeWireFields(trReq);
  assert.equal(trFields.find((f) => f.fieldNumber === 1).bytes.toString('utf8'), 'RIFFWAVE');
  assert.equal(trFields.find((f) => f.fieldNumber === 2).bytes.toString('utf8'), 'audio/wav');
  assert.equal(trFields.find((f) => f.fieldNumber === 3).bytes.toString('utf8'), 'en');

  const trRespRaw = Buffer.concat([encodeField(1, 2, 'Check git status'), encodeField(2, 0, 240)]);
  assert.deepEqual(decodeTranscribeAudioResponse(trRespRaw), { text: 'Check git status', transcriptionTimeMs: 240 });

  // TextToSpeech protobuf encode/decode (includes wire type 5 float32 speed)
  const ttsReq = encodeTextToSpeechRequest('All tests pass', { voiceId: 'ara', language: 'en-US', speed: 1.25, withTimestamps: true });
  const ttsFields = decodeWireFields(ttsReq);
  assert.equal(ttsFields.find((f) => f.fieldNumber === 1).bytes.toString('utf8'), 'All tests pass');
  assert.equal(ttsFields.find((f) => f.fieldNumber === 2).bytes.toString('utf8'), 'ara');
  assert.equal(ttsFields.find((f) => f.fieldNumber === 4).wireType, 5);
  assert.equal(ttsFields.find((f) => f.fieldNumber === 4).bytes.readFloatLE(0), 1.25);

  const ttsRespRaw = Buffer.concat([encodeField(1, 2, Buffer.from([1, 2, 3, 4])), encodeField(2, 2, 'audio/mpeg'), encodeField(3, 0, 180)]);
  const ttsDecoded = decodeTextToSpeechResponse(ttsRespRaw);
  assert.equal(ttsDecoded.mimeType, 'audio/mpeg');
  assert.equal(ttsDecoded.synthesisTimeMs, 180);
  assert.deepEqual([...ttsDecoded.audio], [1, 2, 3, 4]);

  // xAI Realtime URL + session.update (AudioFormat must be object, not string "pcm16")
  const wsUrl = buildRealtimeWsUrl('wss://api.x.ai/v1/realtime?strip_transcript_speech_tags=true', 'grok-voice-3.0');
  assert.ok(wsUrl.includes('model=grok-voice-3.0'));
  const upd = buildSessionUpdatePayload({ voiceId: 'ara', language: 'vi-VN', speed: 1.0 });
  assert.deepEqual(upd.session.audio.input.format, { type: 'audio/pcm', rate: 24000 });
  assert.deepEqual(upd.session.audio.output.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(upd.session.audio.input.transcription.language_hint, 'vi');
  assert.equal(upd.session.tools[0].name, 'send_task');

  // clientSecret & xai-client-secret redaction
  const scrubbed = redactSensitive('{"clientSecret":"cs_live_secret_999"} xai-client-secret.ephemeral_abc123');
  assert.ok(!scrubbed.includes('cs_live_secret_999'));
  assert.ok(!scrubbed.includes('ephemeral_abc123'));
});

test('Grok 2.0.31 unified CLI detection, flags, model parser, and Scheduled Prompt cron/interval engine', () => {
  // Unified detection even when invoked through cursor-agent symlink
  assert.equal(isUnifiedGrokVersion('grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]', '/home/u/.local/bin/cursor-agent'), true);
  assert.equal(isUnifiedGrokVersion('2026.05.16-0338208', '/home/u/.local/bin/cursor-agent'), false);

  // Unified grok args MUST NOT include legacy --trust, --mode, --force, or --auto-review
  const uArgs = buildCliArgs({ kind: 'grok-unified', prompt: 'update the changelog', cwd: '/repo', model: 'grok-4.7', mode: 'plan', permission: 'force', effort: 'high' });
  assert.deepEqual(uArgs.slice(0, 5), ['-p', 'update the changelog', '--output-format', 'stream-json', '--include-partial-messages']);
  assert.ok(uArgs.includes('--permission-mode') && uArgs.includes('plan'));
  assert.ok(uArgs.includes('--cwd') && uArgs.includes('/repo'));
  assert.ok(!uArgs.includes('--trust'));
  assert.ok(!uArgs.includes('--mode'));
  assert.ok(!uArgs.includes('--auto-review'));

  const uForce = buildCliArgs({ kind: 'grok-unified', prompt: 'fix tests', mode: 'agent', permission: 'force' });
  assert.ok(uForce.includes('--always-approve'));

  // Model output parser skips unauthenticated preamble
  assert.deepEqual(parseCliModelsOutput('You are not authenticated.\n\nDefault model: default\n\nAvailable models:\n  * default (default)\n'), []);
  const parsedModels = parseCliModelsOutput('Available models:\n  * grok-4.7 (latest)\n  * composer-2.5\n');
  assert.equal(parsedModels.length, 2);
  assert.equal(parsedModels[0].id, 'grok-4.7');

  // Scheduler cron / interval / validation
  assert.ok(parseCronExpression('0 9 * * 1-5'));
  assert.equal(parseCronExpression('bad cron'), null);
  const baseMs = Date.parse('2027-01-04T08:00:00Z'); // Monday
  const nextMs = computeNextCronRun('0 9 * * 1-5', baseMs);
  assert.ok(nextMs > baseMs);
  assert.equal(parseIntervalMs('10s'), 60_000); // enforces 60s minimum like grok /loop
  assert.equal(parseIntervalMs('30m'), 1_800_000);
  assert.equal(parseIntervalMs('2h'), 7_200_000);

  const norm = normalizeScheduleInput({ name: 'Audit', prompt: 'Check git status', kind: 'interval', interval: '15m' }, '/repo');
  assert.equal(norm.interval, '15m');
  assert.ok(norm.nextRunAt > Date.now());
  assert.throws(() => normalizeScheduleInput({ name: 'Bad', prompt: 'x', kind: 'cron', cron: '99 * * * *' }));
});
