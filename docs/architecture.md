# Architecture — Cursor Hub (Grok Build)

Cursor Hub (`cursor-hub`) is a zero-dependency Node.js 22+ ESM local browser workspace (`--hub`) mirroring the architecture and UI of Google Antigravity's **`agy --hub`** and **`pengzuhao/agy-hub`**, adapted natively for **Cursor / Grok Build CLI**, **Connect-RPC / gRPC (`api2.cursor.sh`)**, and **macOS Keychain authentication**.

## High-Level System Diagram

```mermaid
flowchart LR
  Browser["Browser Workspace UI\n(Vanilla HTML/CSS/JS)"] -->|"POST /api/auth/bootstrap\nSSE + REST (127.0.0.1)"| Server["Loopback HTTP Server\nsrc/server.mjs"]
  Server --> Security["Host/Origin & #t= Guard\nsrc/security.mjs"]
  Server --> Auth["Credential Resolver\nsrc/auth.mjs"]
  Auth --> KC["macOS Keychain\n(cursor-user / Safe Storage)"]
  Auth --> DB["state.vscdb / auth.json /\nCURSOR_API_KEY"]
  Server --> CLI["CLI / ACP Adapter\nsrc/cli-adapter.mjs"]
  Server --> GRPC["HTTP/2 Connect-RPC\nsrc/grpc-client.mjs + proto.mjs"]
  Server --> SDK["SDK Bridge (sdk.v1)\nsrc/sdk-bridge.mjs"]
  Server --> Sim["Simulation Fallback\nsrc/simulator.mjs"]
  Server --> Local["Git, Files, Terminal,\nProcess Scanner"]
```

## Module Map

| File | Responsibility |
| --- | --- |
| `bin/cursor-hub.mjs` | CLI entrypoint supporting `--hub`, `--hub-port`, `--add-dir`, `--cwd`, `--backend`, `--model`, `--mode`, `--no-auth`, `--json`, and subcommands (`status`, `auth`, `usage`, `models`, `rpc`, `logs`, `cleanup-stray`, `doctor`, `version`). |
| `src/config.mjs` | Persistent config (`~/.cursor-hub/config.json`, mode `0600`), atomic writes (`tmp` + `rename`), port validation (`1024..65535`, plus `0` for embedded/test ephemeral binding), path normalization, and regex secret redaction (`redactSensitive`, `maskSecret`). |
| `src/logger.mjs` | Rotating 5 MB redacted daemon logger writing to `~/.cursor-hub/cursor-hub.log` (mode `0600`) with live listener broadcast for SSE log streaming. |
| `src/security.mjs` | Loopback `Host` (`localhost`/`127.0.0.1`/`[::1]` + matching port) and `Origin` validator, timing-safe `#t=<token>` bootstrap exchange, and `HttpOnly; SameSite=Strict` session cookies. |
| `src/auth.mjs` | Multi-source credential resolver: `CURSOR_API_KEY` → macOS Keychain (`cursor-access-token`, `cursor-refresh-token`, `cursor-api-key` for `cursor-user`) → `~/.cursor/auth.json` → Cursor.app `state.vscdb` (including Electron `safeStorage` `v10`/`v11` AES-128-CBC decryption). |
| `src/proto.mjs` | Pure-JS protobuf wire encoder/decoder (incl. `TranscribeAudio`, `TextToSpeech` float32), 5-byte Connect envelope framer/streaming decoder (`StreamStt` Connect-JSON + proto), UUIDv5 session IDs, Jyh cipher `x-cursor-checksum`, and Cursor App header builder. |
| `src/grpc-client.mjs` | Native `node:http2` streaming client (`StreamUnifiedChatWithTools`, `StreamStt`) and unary Connect-JSON/Proto client (`GetCurrentPeriodUsage`, `GetRealtimeVoice`, `MintRealtimeVoiceSecret`, `TranscribeAudio`, `TextToSpeech`), automatic `401` OAuth refresh retry, and percentage-pool usage normalizer. |
| `src/realtime-voice.mjs` | Server-side relay for `AiService/MintRealtimeVoiceSecret` → Node 22 `WebSocket` (`wss://api.x.ai/v1/realtime`, `grok-voice-3.0`), keeping `clientSecret` strictly server-side while bridging audio, transcripts, and `send_task` tool calls over loopback SSE + POST. |
| `src/cli-adapter.mjs` | Detects `grok` (v2.x unified) / `cursor-agent` / `agent`, probes `status --format json` and models, spawns `-p --output-format stream-json`, and guards against print-mode fabricated `AskQuestion` skips (`tiann/hapi#784`). |
| `src/sdk-bridge.mjs` | Locates/spawns `cursor-sdk-bridge`, parses the `cursor-sdk-bridge ready {...}` handshake line, reads the bearer token file, and dispatches `sdk.v1` Connect unary RPCs. |
| `src/simulator.mjs` | Clearly labeled `SIMULATED` backend grounded in real local directory listings and real Git status so every panel remains interactive without a live CLI binary or Cursor token. |
| `src/git.mjs` | Real Git CLI integration (`execFile`, zero shell interpolation): `status`, `diff` (uncommitted, branch-vs-base, whitespace toggle, synthetic untracked diffs), `stage`, `unstage`, `discard`, `commit`, `amend`, `push`, and commit message suggestion. |
| `src/workspace.mjs` | Path-jailed workspace tree & file reader (`403` on traversal), quick search, customizations scanner (`.cursorrules`, `.cursor/rules/*`, `AGENTS.md`, `.grok/workflows/*`, `.agents/skills/*`, `mcp.json`), and workspace auto-discovery (`storage.json` + local repo scan). |
| `src/terminal.mjs` | Multi-tab streaming shell session runner over SSE with persistent `cwd` (`cd` interception), command history, and `SIGTERM` interruption. |
| `src/process-scanner.mjs` | Scans `ps` output for managed/stray `cursor-hub` server processes (excluding shell wrappers & one-shot subcommands), `cursor-agent`/`grok`, and `cursor-sdk-bridge`, checking executable inode staleness on Linux. |
| `src/store.mjs` | Atomic JSON persistence under `~/.cursor-hub/data/` for threads, messages, artifacts (mirrored to disk for Refresh), subagents, inline review comments, and scheduled prompts (`updateSchedule`, `getSchedule`). |
| `src/scheduler.mjs` | Zero-dependency Scheduled Prompt runner (`interval` min 60s, 5-field `cron`, `once` ISO timestamps) executing due prompts against the active backend with SSE event emission and Run Now / Pause / Resume. |
| `src/tui-cli.mjs` | Native Terminal CLI TUI (`cursor-hub --tui`) using `node:readline` + ANSI colors, sharing `store`, `PromptScheduler`, `CursorGrpcClient`, and `realtimeVoiceRelay` with Voice (`StreamStt` via `rec`/`arecord`/`sox`/`ffmpeg`) & Live Voice (`grok-voice-3.0` + simulated fallback). |
| `src/server.mjs` | Loopback HTTP/1.1 + SSE API server (including `/api/voice/*` and `/api/hub/schedules*` routes) and static UI host (`src/public/*`). |
| `src/public/*` | Zero-dependency Vanilla HTML/CSS/JS SPA matching `agy --hub` layout (`index.html`, `styles.css`, `app.js`, `tui.js` for Web TUI mode, `voice.js` for `F5`/`F6` Cursor Voice gRPC + browser fallback, `markdown.js` with inline SVG Mermaid flowcharts, `diff.js` for stacked & split diffs). |

## Bootstrap Auth & Session Flow

1. `cursor-hub --hub` binds exclusively to `127.0.0.1:<port>` (default `4400`) and prints `http://127.0.0.1:<port>/#t=<24-byte-base64url-token>`.
2. Because `#t=` lives in the URL fragment, browsers never transmit it on initial `GET /` HTTP requests or `Referer` headers.
3. On load, `src/public/app.js` extracts `#t=`, sends `POST /api/auth/bootstrap`, receives an `HttpOnly; SameSite=Strict` session cookie, and immediately strips `#t=` from the address bar via `history.replaceState`.
4. Every subsequent `/api/*` request validates:
   - `Host` is `localhost`, `127.0.0.1`, or `[::1]` on the matching bound port (`401` otherwise).
   - If `Origin` is present, its hostname is loopback and port matches (`403` otherwise — why `ssh -L` must match local and remote ports).
   - Session cookie (or `Authorization: Bearer <bootstrapToken>`) is valid via `crypto.timingSafeEqual`.

## Trust & Safety Boundaries

- **Zero Shell Interpolation**: `security`, `git`, `ps`, `python3`, `sqlite3`, `grok`, and `cursor-agent` are invoked strictly via `execFile` / `spawn` argument arrays.
- **Keychain Consent Gate**: On macOS, `cursor-access-token` and `Cursor Safe Storage` Keychain reads are gated behind explicit opt-in flags (`keychainPromptConsent` and `allowSafeStorageDecrypt`) so background status polls never trigger surprise OS dialogs.
- **Path Jail**: `resolveSafeWorkspacePath()` resolves relative paths against the workspace root and rejects any traversal escaping `root + path.sep` with HTTP `403`.
- **Mandatory Redaction**: `redactSensitive()` scrubs `#t=`, `Bearer`, JWTs (`eyJ...`), `crsr_`/`key_` tokens, `--csrf_token`, CSRF/auth headers, and JSON token fields before hitting disk logs, API responses, or the browser UI.
- **XSS-Safe Rendering**: All Markdown, code blocks, diffs, Mermaid labels, and terminal output are HTML-escaped via `escapeHtml()`.

## Persistent Data Layout (`~/.cursor-hub/`)

Override root directory with `CURSOR_HUB_HOME`.

| Path | Mode | Contents |
| --- | --- | --- |
| `config.json` | `0600` | Port, workspaces (`dirs`, `ignoredDirs`), backend, theme, Keychain consent flags, overview section toggles |
| `state.json` | `0600` | Active PID, port, start timestamp, version, fragment-free URL |
| `cursor-hub.log` | `0600` | Rotating redacted daemon log (rotates to `.1` at 5 MB) |
| `data/threads/*.json` | `0600` | Persisted conversations, tool calls, subagents, inline comments |
| `data/artifacts/<threadId>/*` | `0600` | Markdown artifacts mirrored to disk so **Refresh** picks up external edits |
| `data/schedules.json` | `0600` | Local scheduled task definitions |
