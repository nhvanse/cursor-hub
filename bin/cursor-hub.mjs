#!/usr/bin/env node
import { APP_NAME, APP_VERSION, DEFAULT_HUB_PORT, loadConfig, normalizeDir, saveConfig, validatePort } from '../src/config.mjs';
import { getPublicAuthStatus } from '../src/auth.mjs';
import { CursorGrpcClient } from '../src/grpc-client.mjs';
import { detectCliBinaries, listCliModels, probeCliStatus } from '../src/cli-adapter.mjs';
import { detectSdkBridgeBinary } from '../src/sdk-bridge.mjs';
import { getSimulatedUsage } from '../src/simulator.mjs';
import { scanHubProcesses, terminateStrayProcesses } from '../src/process-scanner.mjs';
import { discoverWorkspaces } from '../src/workspace.mjs';
import { createHubServer } from '../src/server.mjs';
import { logger } from '../src/logger.mjs';
import { runCliTui } from '../src/tui-cli.mjs';
import { store } from '../src/store.mjs';
import { computeNextRunAt, normalizeScheduleInput } from '../src/scheduler.mjs';

function parseArgs(argv) {
  const args = argv.slice(2);
  const out = {
    cmd: null,
    subArgs: [],
    hub: false,
    tui: false,
    ui: null,
    port: null,
    addDirs: [],
    cwd: null,
    backend: null,
    model: null,
    mode: null,
    json: false,
    noAuth: false,
    lines: 120,
    rpcEndpoint: null,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--hub') out.hub = true;
    else if (a === '--tui') out.tui = true;
    else if (a === '--ui' && args[i + 1]) out.ui = args[++i].toLowerCase();
    else if (a === '--hub-port' && args[i + 1]) out.port = validatePort(args[++i]);
    else if (a === '--add-dir' && args[i + 1]) out.addDirs.push(normalizeDir(args[++i]));
    else if (a === '--cwd' && args[i + 1]) out.cwd = normalizeDir(args[++i]);
    else if (a === '--backend' && args[i + 1]) out.backend = args[++i];
    else if (a === '--model' && args[i + 1]) out.model = args[++i];
    else if (a === '--mode' && args[i + 1]) out.mode = args[++i];
    else if (a === '--log-file' && args[i + 1]) process.env.CURSOR_HUB_LOG_FILE = args[++i];
    else if ((a === '-n' || a === '--lines') && args[i + 1]) out.lines = Number(args[++i]) || 120;
    else if (a === '--json') out.json = true;
    else if (a === '--no-auth') out.noAuth = true;
    else if (a === '--help' || a === '-h') out.cmd = 'help';
    else if (a === '--version' || a === '-v') out.cmd = 'version';
    else if (!a.startsWith('-') && !out.cmd) out.cmd = a;
    else if (!a.startsWith('-') && out.cmd === 'rpc' && !out.rpcEndpoint) out.rpcEndpoint = a;
    else if (out.cmd === 'schedule') out.subArgs.push(a);
  }

  if (out.tui && !out.cmd) out.cmd = 'tui';
  if (out.hub && !out.cmd) out.cmd = 'hub';
  if (!out.cmd) {
    out.cmd = out.ui === 'tui' ? 'tui' : 'hub';
  }
  return out;
}

function printHelp() {
  console.log(`${APP_NAME} v${APP_VERSION}
Chat UI (--hub) & Terminal UI (--tui) for Cursor / Grok Build CLI with macOS Keychain auth, Voice gRPC, and Scheduled Prompts.

Usage:
  cursor-hub --hub [options]         Start the loopback browser Web UI (Chat UI & Web TUI, default port ${DEFAULT_HUB_PORT})
  cursor-hub --tui [options]         Launch native Terminal UI with Voice/Live & Scheduled Prompts
  cursor-hub schedule <action>       Manage scheduled prompts (list | add | pause | resume | del)
  cursor-hub status [--json]         Show hub health, auth source, CLI/SDK binaries, processes, workspaces
  cursor-hub auth [--json]           Inspect macOS Keychain / Safe Storage / auth.json / CURSOR_API_KEY
  cursor-hub usage [--json]          Fetch DashboardService/GetCurrentPeriodUsage (or simulated preview)
  cursor-hub models [--json]         List models via CLI, gRPC AvailableModels, or fallback catalog
  cursor-hub rpc <method> [--json]   Call aiserver.v1 unary RPC (GetCurrentPeriodUsage, GetPlanInfo, GetEmail, AvailableModels, GetRealtimeVoice)
  cursor-hub logs [-n <lines>]       Tail redacted daemon logs
  cursor-hub cleanup-stray           Safely terminate stray cursor-hub processes
  cursor-hub doctor [--json]         Diagnose environment, binaries, keychain, and git workspace
  cursor-hub version                 Print version

Flags:
  --hub                    Serve the Web UI on localhost (loopback only)
  --tui                    Launch native terminal TUI (shares threads, Voice gRPC & schedules)
  --ui <chat|tui>          Persist and launch default UI mode (chat or tui)
  --hub-port <port>        Port to bind (default ${DEFAULT_HUB_PORT}, range 1024..65535)
  --add-dir <path>         Register an additional workspace directory (repeatable)
  --cwd <path>             Set active workspace directory
  --backend <mode>         auto | cli | acp | grpc | sdk | sim
  --model <id>             Default model identifier
  --mode <mode>            Default mode: agent | plan | ask
  --log-file <path>        Override log file path
  --no-auth                Disable #t= bootstrap auth (local automated tests only)
  --json                   Output structured JSON`);
}

async function main() {
  const opts = parseArgs(process.argv);

  if (opts.cmd === 'help') {
    printHelp();
    return;
  }
  if (opts.cmd === 'version') {
    console.log(`${APP_NAME} v${APP_VERSION}`);
    return;
  }

  if (opts.backend || opts.model || opts.mode || opts.ui === 'chat' || opts.ui === 'tui') {
    const patch = {};
    if (opts.backend) patch.backend = opts.backend;
    if (opts.model) patch.defaultModel = opts.model;
    if (opts.mode) patch.defaultMode = opts.mode;
    if (opts.ui === 'chat' || opts.ui === 'tui') patch.defaultUi = opts.ui;
    saveConfig(patch);
  }

  if (opts.cmd === 'tui') {
    await runCliTui({ cwd: opts.cwd, model: opts.model, mode: opts.mode });
    return;
  }

  if (opts.cmd === 'schedule') {
    store.ensureLoaded();
    const [sub = 'list', ...rest] = opts.subArgs;
    if (sub === 'list') {
      const list = store.listSchedules();
      if (opts.json) return console.log(JSON.stringify({ schedules: list }, null, 2));
      if (!list.length) return console.log('No scheduled prompts configured.');
      for (const s of list) {
        const spec = s.kind === 'interval' ? `every ${s.interval}` : s.kind === 'once' ? `once ${s.runAt}` : `cron ${s.cron}`;
        console.log(`${s.id}  [${s.enabled === false ? 'paused' : 'active'}]  ${s.name}  (${spec})  runs=${s.runCount || 0}  status=${s.lastStatus || 'never'}`);
      }
      return;
    }
    if (sub === 'add') {
      const spec = rest.shift() || '';
      const prompt = rest.join(' ').trim();
      if (!spec || !prompt) {
        console.error('Usage: cursor-hub schedule add <interval|cron> <prompt...>');
        process.exit(1);
      }
      const isCron = spec.split(/\s+/).length === 5;
      const norm = normalizeScheduleInput(
        isCron
          ? { name: prompt.slice(0, 48), prompt, kind: 'cron', cron: spec }
          : { name: prompt.slice(0, 48), prompt, kind: 'interval', interval: spec },
        opts.cwd || loadConfig().activeWorkspace
      );
      const rec = store.addSchedule(norm);
      console.log(opts.json ? JSON.stringify(rec, null, 2) : `Created ${rec.id} (${rec.name})`);
      return;
    }
    if (sub === 'pause' || sub === 'resume') {
      const id = rest[0];
      const existing = store.getSchedule(id);
      if (!existing) { console.error(`Schedule not found: ${id}`); process.exit(1); }
      const enabled = sub === 'resume';
      const updated = store.updateSchedule(id, { enabled, nextRunAt: enabled ? computeNextRunAt({ ...existing, enabled: true }) : null });
      console.log(opts.json ? JSON.stringify(updated, null, 2) : `${enabled ? 'Resumed' : 'Paused'} ${id}`);
      return;
    }
    if (sub === 'del' || sub === 'delete') {
      store.deleteSchedule(rest[0]);
      console.log(`Deleted ${rest[0]}`);
      return;
    }
    console.error('Usage: cursor-hub schedule [list | add <30m|"0 9 * * 1-5"> <prompt> | pause <id> | resume <id> | del <id>]');
    process.exit(1);
  }

  if (opts.cmd === 'status' || opts.cmd === 'doctor') {
    const cfg = loadConfig();
    const [cli, cliStatus, sdk, auth, procs] = await Promise.all([
      detectCliBinaries(),
      probeCliStatus(),
      detectSdkBridgeBinary(),
      getPublicAuthStatus(),
      scanHubProcesses(process.pid),
    ]);
    const discovered = discoverWorkspaces(cfg.dirs, cfg.ignoredDirs);
    const snap = {
      name: APP_NAME,
      version: APP_VERSION,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      port: cfg.port,
      backend: cfg.backend,
      auth,
      cliBinaries: cli,
      cliStatus,
      sdkBridge: sdk,
      processes: procs,
      workspaces: cfg.dirs,
      discoveredWorkspaces: discovered,
    };
    if (opts.json) {
      console.log(JSON.stringify(snap, null, 2));
      return;
    }
    console.log(`${APP_NAME} v${APP_VERSION} (${process.platform}/${process.arch}, Node ${process.version})`);
    console.log(`  Port:        http://127.0.0.1:${cfg.port} (backend: ${cfg.backend})`);
    console.log(`  Auth:        ${auth.authenticated ? `AUTHENTICATED via ${auth.sourceLabel}` : 'NOT AUTHENTICATED'} ${auth.tokenPreview ? `[${auth.tokenPreview}]` : ''}`);
    console.log(`  CLI:         ${cli.length ? cli.map((c) => `${c.name} (${c.version})`).join(', ') : 'none found (simulation mode available)'}`);
    console.log(`  SDK Bridge:  ${sdk.available ? sdk.path : 'not installed'}`);
    console.log(`  Processes:   ${procs.length} matching (${procs.filter((p) => p.isStray).length} stray)`);
    console.log(`  Workspaces:  ${cfg.dirs.length} managed, ${discovered.length} discovered`);
    return;
  }

  if (opts.cmd === 'auth') {
    const auth = await getPublicAuthStatus();
    if (opts.json) return console.log(JSON.stringify(auth, null, 2));
    console.log(`Auth status: ${auth.authenticated ? 'AUTHENTICATED' : 'NOT AUTHENTICATED'}`);
    console.log(`Platform:    ${auth.platform}`);
    console.log(`Active src:  ${auth.sourceLabel}`);
    if (auth.tokenPreview) console.log(`Token:       ${auth.tokenPreview}`);
    console.log('\nChecked sources:');
    for (const s of auth.sources) {
      console.log(`  - ${s.label}: ${s.available ? 'OK' : `unavailable (${s.reason})`}`);
    }
    console.log('\nmacOS Keychain helper commands:');
    console.log(`  Read CLI token:   ${auth.keychainCommands.readAccessToken}`);
    console.log(`  Store API key:    ${auth.keychainCommands.storeApiKey}`);
    return;
  }

  if (opts.cmd === 'usage') {
    try {
      const data = await new CursorGrpcClient().getCurrentPeriodUsage();
      console.log(JSON.stringify(data, null, 2));
    } catch (err) {
      const sim = getSimulatedUsage();
      if (opts.json) {
        console.log(JSON.stringify({ ...sim, fallbackReason: err.message }, null, 2));
      } else {
        console.log(`[Simulated fallback — ${err.message}]`);
        console.log(JSON.stringify(sim.normalized, null, 2));
      }
    }
    return;
  }

  if (opts.cmd === 'models') {
    const res = await listCliModels();
    if (opts.json) return console.log(JSON.stringify(res, null, 2));
    console.log(`Source: ${res.source}`);
    for (const m of res.models) console.log(`  - ${m.id.padEnd(28)} ${m.label}`);
    return;
  }

  if (opts.cmd === 'rpc') {
    const endpoint = opts.rpcEndpoint || 'getCurrentPeriodUsage';
    const map = {
      getCurrentPeriodUsage: '/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
      GetCurrentPeriodUsage: '/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
      getPlanInfo: '/aiserver.v1.DashboardService/GetPlanInfo',
      GetPlanInfo: '/aiserver.v1.DashboardService/GetPlanInfo',
      getEmail: '/aiserver.v1.AuthService/GetEmail',
      GetEmail: '/aiserver.v1.AuthService/GetEmail',
      availableModels: '/aiserver.v1.AiService/AvailableModels',
      AvailableModels: '/aiserver.v1.AiService/AvailableModels',
    };
    const rpcPath = map[endpoint] || endpoint;
    const client = new CursorGrpcClient();
    const res = await client.unaryJson(rpcPath, {});
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (opts.cmd === 'logs') {
    for (const line of logger.tail(opts.lines)) console.log(line);
    return;
  }

  if (opts.cmd === 'cleanup-stray') {
    const res = await terminateStrayProcesses(process.pid);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  // Default: start --hub browser UI server
  let hub;
  try {
    hub = await createHubServer({
      port: opts.port ?? loadConfig().port,
      addDirs: opts.addDirs,
      cwd: opts.cwd,
      disableAuth: opts.noAuth,
    });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      const p = opts.port ?? loadConfig().port;
      console.error(`Error: Port ${p} is already in use. Retry with: cursor-hub --hub --hub-port ${p + 1}`);
      process.exit(1);
    }
    throw err;
  }

  console.log(`\n${APP_NAME} v${APP_VERSION}`);
  console.log(`Server listening on loopback (127.0.0.1:${hub.port})`);
  console.log(`\nOpen in your browser:\n  ${hub.url}\n`);
  console.log(`Remote SSH forwarding (keep local and remote ports identical):\n  ssh -L ${hub.port}:localhost:${hub.port} user@remote-host\n`);
  console.log(`Press Ctrl+C to stop.`);

  const shutdown = async () => {
    console.log('\nShutting down Cursor Hub...');
    await hub.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`Fatal: ${err.message}`);
  process.exit(1);
});
