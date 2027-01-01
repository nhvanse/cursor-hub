# Cursor Hub (Grok Build)

A zero-dependency local browser visual workspace (`--hub`) for **Cursor / Grok Build CLI**, supporting **macOS Keychain authentication**, **Cursor.app `Cursor Safe Storage` v10 decryption**, **direct Connect-RPC / gRPC calls (`api2.cursor.sh`)**, **`cursor-sdk-bridge` (`sdk.v1`)**, and **single-instance hub daemon management** — built to match the architecture, features, and UI of Google Antigravity's **`agy --hub`** and **`pengzuhao/agy-hub`**.

![Cursor Hub Dark Mode Workspace](./docs/screenshots/01-workspace-dark.png)

> **Note on Simulation Mode:** When neither `grok` / `cursor-agent` CLI nor a live Cursor token is available on the host, Cursor Hub automatically enters a clearly labeled **SIMULATED** mode grounded in real local workspace files and real Git status so every panel, stream, diff, artifact, and envelope inspector works end-to-end.

## Documentation

- [Architecture & Security Model (`docs/architecture.md`)](./docs/architecture.md) — Mermaid system diagram, module map, `#t=` bootstrap auth flow, path jail, and persistent `~/.cursor-hub/` layout.
- [macOS Keychain, Connect-RPC / gRPC & SDK Bridge (`docs/keychain-and-grpc.md`)](./docs/keychain-and-grpc.md) — `cursor-user` Keychain items, `Cursor Safe Storage` v10/v11 AES-128-CBC decryption, Jyh cipher `x-cursor-checksum`, 5-byte Connect envelope framing, `aiserver.v1` endpoints, and `bonusSpend` normalization fix.
- [Feature & UI Comparison vs. AGY Hub (`COMPARISON.md`)](./COMPARISON.md) — Side-by-side matrix comparing `agy --hub`, `pengzuhao/agy-hub`, and Cursor Hub.

## Screenshots

All screenshots below are captured directly from the running loopback server (`node ./bin/cursor-hub.mjs --hub`) via headless Google Chrome against a real Git repository.

### Planning, Streaming Tool Calls & Mermaid Artifacts

![Implementation Plan artifact with SVG Mermaid architecture diagram](./docs/screenshots/02-plan-artifact-mermaid.png)

### Side-by-Side Git Review Diffs

![Split side-by-side Git diff viewer with file chips and Commit button](./docs/screenshots/03-review-split-diff.png)

### gRPC & Auth Inspector (Plan Usage Pools & macOS Keychain)

![gRPC and Auth inspector with Cursor Plan Usage pool meters and redacted headers](./docs/screenshots/04-grpc-auth-inspector.png)

### Hub Manager (Daemon Health, Processes, Workspaces & Redacted Logs)

![Hub Manager tab showing daemon PID, managed workspaces, process audit, and redacted logs](./docs/screenshots/05-hub-manager.png)

### Integrated Multi-Tab Terminal

![Integrated streaming terminal executing real git status and node command](./docs/screenshots/06-terminal.png)

### Light Mode & Built-In `vs. AGY Hub` Parity Matrix

![Light mode workspace with built-in vs. AGY Hub parity table](./docs/screenshots/07-light-mode-parity.png)

### Voice Dictation (`F5`) & Live Voice Mode (`F6`, Cursor Voice gRPC)

![Live Voice Mode bar with waveform, transport pill, Simulate, Mute, Interrupt, and End controls](./docs/screenshots/08-live-voice-mode.png)

### Scheduled Prompts (`interval` / `cron` / `once` + Run Now)

![Scheduled Prompts panel with interval/cron/one-off form, Run Now, Pause, and live SSE status](./docs/screenshots/09-scheduled-prompts.png)

### Browser Terminal UI (TUI) with Voice/Live & Schedules

![Web TUI mode showing ASCII audio waveform, Voice/Live buttons, Scheduled Prompts drawer, and monospace transcript](./docs/screenshots/10-web-tui-voice-schedules.png)

## Quick Start

```bash
cd cursor-hub
node ./bin/cursor-hub.mjs --hub
# or custom port & extra workspaces:
node ./bin/cursor-hub.mjs --hub --hub-port 4401 --add-dir /path/to/repo
# or launch native Terminal UI (TUI) sharing threads, Voice gRPC & Scheduled Prompts:
node ./bin/cursor-hub.mjs --tui
# or persist default UI (chat | tui):
node ./bin/cursor-hub.mjs --hub --ui tui
```

Open the printed loopback URL (including `#t=<token>`):

```text
http://127.0.0.1:4400/#t=<session-bootstrap-token>
```

The browser tab exchanges `#t=` via `POST /api/auth/bootstrap` for an `HttpOnly; SameSite=Strict` cookie and immediately clears the token fragment from the address bar via `history.replaceState`.

### Remote Access over SSH (`ssh -L`)

Keep local and remote ports identical (`Host` and `Origin` headers are validated strictly):

```bash
# Local machine
ssh -L 4400:localhost:4400 user@remote-host

# Remote host
node ./bin/cursor-hub.mjs --hub --hub-port 4400
```

## CLI Subcommands

| Command | Description |
| --- | --- |
| `cursor-hub --hub [--hub-port <port>] [--ui chat\|tui] [--add-dir <path>]` | Launch the local loopback Web UI (Chat UI + Web TUI) |
| `cursor-hub --tui [--cwd <path>] [--model <id>]` | Launch native Terminal UI with Voice/Live (`StreamStt` / `grok-voice-3.0`) & Scheduled Prompts |
| `cursor-hub schedule [list\|add\|pause\|resume\|del]` | Manage scheduled prompts (`interval`, `cron`, `once`) from the terminal |
| `cursor-hub status [--json]` | Show daemon health, auth source, CLI/SDK binaries, processes, workspaces |
| `cursor-hub auth [--json]` | Inspect macOS Keychain, `Cursor Safe Storage`, `auth.json`, `CURSOR_API_KEY` |
| `cursor-hub usage [--json]` | Call `DashboardService/GetCurrentPeriodUsage` + `GetPlanInfo` |
| `cursor-hub models [--json]` | Probe models via CLI, gRPC `AvailableModels`, or fallback catalog |
| `cursor-hub rpc <method> [--json]` | Invoke unary `aiserver.v1` RPC (`GetCurrentPeriodUsage`, `GetPlanInfo`, `GetEmail`, `AvailableModels`, `GetRealtimeVoice`) |
| `cursor-hub logs [-n <lines>]` | Tail redacted rotating daemon logs (`~/.cursor-hub/cursor-hub.log`) |
| `cursor-hub cleanup-stray` | Safely `SIGTERM` stray non-managed `cursor-hub` processes |
| `cursor-hub doctor [--json]` | Full diagnostic snapshot |

## macOS Keychain & Token Resolution Order

1. **`CURSOR_API_KEY` env var**
2. **macOS Keychain (CLI login)** — `security find-generic-password` (no shell interpolation, consent-gated):
   - Service `cursor-access-token`, account `cursor-user`
   - Service `cursor-refresh-token`, account `cursor-user`
   - Service `cursor-api-key`, account `cursor-user`
3. **`~/.cursor/auth.json`** (`AGENT_CLI_CREDENTIAL_STORE=file` / headless Linux)
4. **Cursor.app `state.vscdb`** (`~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`) — decrypts `cursor-safe-storage:v1:` blobs with Keychain service `"Cursor Safe Storage"` (checking **both** `"Cursor Key"` and legacy `"Cursor"` account names).

See [docs/keychain-and-grpc.md](./docs/keychain-and-grpc.md) for the exact `security` commands, decryption parameters, and Connect-RPC framing details.

## Transports Supported

- **Unified Grok Build 2.x CLI (`grok 2.0.31`, `agent-host`, `cursor-agent` symlink)**: Tested directly against installed `grok 2.0.31 [unified]`. Uses `-p <prompt> --output-format stream-json --include-partial-messages --cwd <dir> --permission-mode <plan|auto|default>` (or `--always-approve`) and `--effort <level>`, `whoami` auth check, and `agent stdio` / `agent serve` probes. Auto mode checks CLI login state before preferring `cli` over `grpc`/`sim`.
- **Legacy Cursor CLI (`cursor-agent`)**: Supports `--stream-partial-output`, `--mode`, `--force`, `--auto-review`, `--trust`, and `acp`. Includes the print-mode fabricated `AskQuestion` skip guard (`tiann/hapi#784`).
- **Direct Connect-RPC / gRPC (`api2.cursor.sh`)**: Built on native `node:http2` + pure-JS protobuf encoder/decoder + 5-byte Connect envelope framer + Jyh cipher `x-cursor-checksum` + automatic `401` OAuth refresh (`POST /oauth/token`), plus Cursor Voice RPCs (`StreamStt`, `GetRealtimeVoice`, `MintRealtimeVoiceSecret` → server-side `grok-voice-3.0` WS relay, optional `TranscribeAudio` & `TextToSpeech`).
- **Cursor SDK Bridge (`cursor-sdk-bridge`, `sdk.v1`)**: Ready-line handshake parser, bearer token file reader, and `SdkBridgeControlService` / `SdkCursorService` / `SdkAgentService` Connect client.
- **Simulation Mode (`sim`)**: Grounded in real local workspace files and real Git status; explicitly badged `SIMULATED` everywhere.

## Keyboard Shortcuts (Matching `agy --hub`)

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + K` | Command palette (includes Switch Chat UI / TUI, Voice, Scheduled Prompts) |
| `Ctrl/Cmd + Shift + B` | Toggle side panel |
| `Ctrl/Cmd + Alt + O` | Toggle Overview panel |
| `Ctrl/Cmd + Shift + M` | Maximize / restore side panel (shows floating mini-composer) |
| `Ctrl/Cmd + D` | Split conversation view right |
| `Ctrl/Cmd + P` | Open Files browser |
| `Ctrl/Cmd + Shift + T` | Reopen last closed tab |
| `F5` / `Ctrl+Shift+Space` | Toggle voice dictation (`AiService/StreamStt` + browser fallback) in **both** Chat UI & TUI |
| `F6` | Toggle two-way Live Voice mode (`MintRealtimeVoiceSecret` → `grok-voice-3.0`) in **both** Chat UI & TUI |
| `Esc` | Close active modal or autocomplete |

## Troubleshooting

- **Port `4400` already in use**: Restart with `node ./bin/cursor-hub.mjs --hub --hub-port 4401` (and match both sides if forwarding over `ssh -L`).
- **`401 Unauthorized Host` / `403 Forbidden Origin`**: Always open `http://127.0.0.1:<port>/#t=<token>` (not a LAN IP) and keep local and remote `ssh -L` port numbers identical.
- **macOS Keychain prompt denied**: Enable **Settings → Allow reading `cursor-access-token` from macOS Keychain** (or **Allow decrypting Cursor.app `Cursor Safe Storage` v10 tokens**) and click **Read Keychain Now** inside **gRPC & Auth**.
- **Voice RPC fallback / `Upgrade to Pro.`**: Dictation prefers `AiService/StreamStt` (works without Pro-only unary `TranscribeAudio`). Live Voice uses `MintRealtimeVoiceSecret` → server-side xAI Realtime WebSocket (`grok-voice-3.0`), keeping `clientSecret` strictly on the server. When unauthenticated or without a mic, Cursor Hub transparently shows `Browser Speech` or `Simulated Mic` with a `Simulate` button.
- **Installing official `grok 2.0.31` CLI**: `curl -fsSL https://x.ai/cli/unified/install.sh | bash` (verified on Linux x64), then sign in via `grok login --device-code` or set `XAI_API_KEY` / `CURSOR_API_KEY`.

## Running Tests

```bash
npm test
```

Runs `node --test` (`14/14` tests) covering `Cursor Safe Storage` v10/v11 crypto roundtrips, JWT/`clientSecret` redaction, Jyh checksum, Connect-RPC 5-byte envelopes, protobuf wire codec (including `StreamStt`, `TranscribeAudio`, and `TextToSpeech` float32), xAI Realtime `session.update` payload validation, real **Grok 2.0.31** CLI flag builder & model output parser, **Scheduled Prompts** cron/interval/one-off engine (`Run Now`, pause/resume, SSE), `GetCurrentPeriodUsage` normalization, CLI `stream-json` safety guard, SDK bridge handshake, path-jailed file/customization scanning (`403` on traversal), real Git diff/stage/commit lifecycle, Markdown/Mermaid SVG/Diff XSS safety, DOM ID integrity (including `tui.js`), native CLI TUI smoke test (`--tui`), and end-to-end HTTP loopback security + SSE streaming + `/api/voice/*` routes.

## License

MIT
