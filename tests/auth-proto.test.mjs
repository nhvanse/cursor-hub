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
  decodeWireFields,
  encodeConnectEnvelope,
  encodeField,
  encodeUnifiedChatRequest,
  encodeVarint,
  extractChatTextFromProto,
  generateCursorChecksum,
  uuidv5Dns,
} from '../src/proto.mjs';
import { normalizeUsageResponse } from '../src/grpc-client.mjs';
import { parseStreamJsonEvent } from '../src/cli-adapter.mjs';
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
