import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHubServer } from '../src/server.mjs';

test('end-to-end loopback security, #t= bootstrap auth, SSE chat, artifacts, terminal, rpc, and CLI', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-hub-home-'));
  process.env.CURSOR_HUB_HOME = tmpHome;

  const hub = await createHubServer({
    port: 0,
    cwd: path.resolve('.'),
    bootstrapToken: 'test-bootstrap-token-xyz',
  });

  try {
    const base = `http://127.0.0.1:${hub.port}`;

    // Health check works without session
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    const hj = await health.json();
    assert.equal(hj.ok, true);

    // Unauthenticated API blocked
    const unauth = await fetch(`${base}/api/status`);
    assert.equal(unauth.status, 401);

    // Wrong Origin blocked (403)
    const badOrigin = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example.com' },
      body: JSON.stringify({ token: 'test-bootstrap-token-xyz' }),
    });
    assert.equal(badOrigin.status, 403);

    // Wrong token blocked
    const badTok = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'wrong' }),
    });
    assert.equal(badTok.status, 401);

    // Valid bootstrap sets HttpOnly SameSite=Strict cookie
    const boot = await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'test-bootstrap-token-xyz' }),
    });
    assert.equal(boot.status, 200);
    const cookie = boot.headers.get('set-cookie');
    assert.ok(cookie.includes('HttpOnly'));
    assert.ok(cookie.includes('SameSite=Strict'));
    const hdrs = { cookie: cookie.split(';')[0], 'content-type': 'application/json' };

    // Status + Usage + Models + RPC Headers + Envelope Codec
    const status = await (await fetch(`${base}/api/status`, { headers: hdrs })).json();
    assert.equal(status.port, hub.port);
    assert.equal(status.backendEffective, 'sim');

    const usage = await (await fetch(`${base}/api/usage`, { headers: hdrs })).json();
    assert.equal(usage.simulated, true);
    assert.ok(usage.normalized.pools.length >= 2);

    const rpcHdrs = await (await fetch(`${base}/api/rpc/headers`, { headers: hdrs })).json();
    assert.ok(rpcHdrs.headers['x-cursor-checksum']);
    assert.equal(rpcHdrs.headers.authorization, '(missing token)');

    const env = await (
      await fetch(`${base}/api/rpc/frame-inspect`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ flags: 1, payload: '{"ping":true}' }),
      })
    ).json();
    assert.equal(env.decodedFrames[0].compressed, true);

    // Thread lifecycle + SSE /plan streaming + artifact approve + inline comment
    const created = await (
      await fetch(`${base}/api/threads`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ title: 'E2E Plan Test' }),
      })
    ).json();
    assert.ok(created.id);

    const cmt = await (
      await fetch(`${base}/api/threads/${created.id}/comments`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ file: 'README.md', line: 3, text: 'Tighten intro' }),
      })
    ).json();
    assert.ok(cmt.id);

    const sseRes = await fetch(`${base}/api/threads/${created.id}/send`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ prompt: '/plan Build OAuth refresh flow', mode: 'plan' }),
    });
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('event: done'));
    assert.ok(sseText.includes('Implementation Plan'));

    const threadAfter = await (await fetch(`${base}/api/threads/${created.id}`, { headers: hdrs })).json();
    assert.equal(threadAfter.artifacts.length, 1);
    const artId = threadAfter.artifacts[0].id;

    const appArt = await (
      await fetch(`${base}/api/threads/${created.id}/artifacts/${artId}/action`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ action: 'approve' }),
      })
    ).json();
    assert.equal(appArt.artifact.status, 'approved');

    // Integrated terminal exec
    const term = await (await fetch(`${base}/api/terminals`, { method: 'POST', headers: hdrs, body: '{}' })).json();
    const tExec = await (
      await fetch(`${base}/api/terminals/${term.id}/exec`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ command: 'echo HELLO_TERM' }),
      })
    ).text();
    assert.ok(tExec.includes('HELLO_TERM'));
    await fetch(`${base}/api/terminals/${term.id}`, { method: 'DELETE', headers: hdrs });

    // Review / Files / Customizations / Hub / RPC routes
    const gDiff = await (await fetch(`${base}/api/git/diff?mode=uncommitted`, { headers: hdrs })).json();
    assert.equal(gDiff.isRepo, true);
    const fTree = await (await fetch(`${base}/api/files/tree`, { headers: hdrs })).json();
    assert.ok(fTree.tree.length > 0);
    const fRead = await (await fetch(`${base}/api/files/read?path=package.json`, { headers: hdrs })).json();
    assert.ok(fRead.content.includes('cursor-hub'));
    const fTraversal = await fetch(`${base}/api/files/read?path=../../etc/passwd`, { headers: hdrs });
    assert.equal(fTraversal.status, 403);
    assert.notEqual(hub.port, 4400);
    const cust = await (await fetch(`${base}/api/customizations`, { headers: hdrs })).json();
    assert.ok(Array.isArray(cust.rules) && Array.isArray(cust.workflows));
    const procs = await (await fetch(`${base}/api/hub/processes`, { headers: hdrs })).json();
    assert.equal(procs.managedPid, process.pid);
    const logs = await (await fetch(`${base}/api/hub/logs?lines=20`, { headers: hdrs })).json();
    assert.ok(Array.isArray(logs.lines));
    const schAdd = await (await fetch(`${base}/api/hub/schedules`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ name: 'Daily check', kind: 'cron', cron: '0 9 * * 1-5', prompt: 'Summarize git status' }),
    })).json();
    assert.ok(schAdd.id);
    assert.ok(schAdd.nextRunAt > Date.now());
    const schList = await (await fetch(`${base}/api/hub/schedules`, { headers: hdrs })).json();
    assert.equal(schList.schedules.length, 1);

    // Pause / Resume / Run Now
    const schPause = await (await fetch(`${base}/api/hub/schedules/${schAdd.id}`, {
      method: 'PATCH',
      headers: hdrs,
      body: JSON.stringify({ enabled: false }),
    })).json();
    assert.equal(schPause.enabled, false);
    assert.equal(schPause.nextRunAt, null);

    const schRun = await (await fetch(`${base}/api/hub/schedules/${schAdd.id}/run`, {
      method: 'POST',
      headers: hdrs,
    })).json();
    assert.equal(schRun.ok, true);
    assert.ok(schRun.threadId);
    assert.equal(schRun.schedule.runCount, 1);
    assert.equal(schRun.schedule.lastStatus, 'ok');

    await fetch(`${base}/api/hub/schedules/${schAdd.id}`, { method: 'DELETE', headers: hdrs });

    // Default UI config setting roundtrip (Chat UI | TUI)
    const cfgPatch = await (await fetch(`${base}/api/config`, {
      method: 'PATCH',
      headers: hdrs,
      body: JSON.stringify({ defaultUi: 'tui' }),
    })).json();
    assert.equal(cfgPatch.defaultUi, 'tui');
    await fetch(`${base}/api/config`, { method: 'PATCH', headers: hdrs, body: JSON.stringify({ defaultUi: 'chat' }) });

    const rpcCall = await (await fetch(`${base}/api/rpc/call`, { method: 'POST', headers: hdrs, body: JSON.stringify({ endpoint: 'getCurrentPeriodUsage', payload: {} }) })).json();
    assert.equal(rpcCall.live, false);
    assert.ok(rpcCall.simulatedHint);

    // Cursor Voice gRPC routes (honest unauthenticated/fallback responses when no Cursor token is attached)
    const vStatus = await (await fetch(`${base}/api/voice/status`, { headers: hdrs })).json();
    assert.equal(vStatus.simulated, true);
    assert.equal(vStatus.voiceId, 'ara');
    assert.equal(vStatus.endpoints.streamStt, '/aiserver.v1.AiService/StreamStt');
    assert.equal(vStatus.endpoints.mintRealtimeVoiceSecret, '/aiserver.v1.AiService/MintRealtimeVoiceSecret');

    const vSttBad = await fetch(`${base}/api/voice/stream-stt`, { method: 'POST', headers: hdrs, body: JSON.stringify({}) });
    assert.equal(vSttBad.status, 400);
    const vSttUnauth = await fetch(`${base}/api/voice/stream-stt`, { method: 'POST', headers: hdrs, body: JSON.stringify({ chunks: ['AAAA'] }) });
    assert.equal(vSttUnauth.status, 401);

    const vTrans = await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: hdrs, body: JSON.stringify({ audioBase64: 'AAAA' }) });
    assert.equal(vTrans.status, 401);
    assert.equal((await vTrans.json()).fallbackRecommended, 'stream-stt');

    const vTts = await fetch(`${base}/api/voice/tts`, { method: 'POST', headers: hdrs, body: JSON.stringify({ text: 'Hello' }) });
    assert.equal(vTts.status, 401);
    assert.equal((await vTts.json()).fallbackRecommended, 'browser');

    const vSecret = await fetch(`${base}/api/voice/realtime-secret`, { method: 'POST', headers: hdrs, body: JSON.stringify({ language: 'en-US' }) });
    assert.equal(vSecret.status, 401);
    assert.equal((await vSecret.json()).hasClientSecret, false);

    const vStart = await fetch(`${base}/api/voice/realtime/start`, { method: 'POST', headers: hdrs, body: JSON.stringify({ language: 'en-US' }) });
    assert.equal(vStart.status, 401);

    // CLI subcommands & TUI smoke
    const cliStatus = execFileSync('node', ['./bin/cursor-hub.mjs', 'status', '--json'], { encoding: 'utf8' });
    const parsedCli = JSON.parse(cliStatus);
    assert.equal(parsedCli.version, '1.0.0');

    const cliModels = execFileSync('node', ['./bin/cursor-hub.mjs', 'models', '--json'], { encoding: 'utf8' });
    assert.ok(JSON.parse(cliModels).models.length > 0);

    const cliTuiOut = execFileSync('node', ['./bin/cursor-hub.mjs', '--tui'], {
      input: '/voice status\n/schedule list\n/quit\n',
      encoding: 'utf8',
    });
    assert.ok(cliTuiOut.includes('Voice Status'));
    assert.ok(cliTuiOut.includes('Exited Cursor Hub TUI'));
  } finally {
    await hub.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
