# Cursor Hub (Grok Build)

A zero-dependency local browser visual workspace (`--hub`) for **Cursor / Grok Build CLI**, supporting **macOS Keychain authentication**, **Cursor.app `Cursor Safe Storage` v10 decryption**, **direct Connect-RPC / gRPC calls (`api2.cursor.sh`)**, **`cursor-sdk-bridge` (`sdk.v1`)**, and **single-instance hub daemon management** — built to match the architecture, features, and UI of Google Antigravity's **`agy --hub`** and **`pengzuhao/agy-hub`**.

> **Note on Simulation Mode:** When neither `grok` / `cursor-agent` CLI nor a live Cursor token is available on the host (e.g., on a fresh CI/devbox), Cursor Hub automatically enters a clearly labeled **SIMULATED** mode grounded in real local workspace files and real Git status so every panel, stream, diff, artifact, and envelope inspector works end-to-end.

## Quick Start

```bash
cd cursor-hub
node ./bin/cursor-hub.mjs --hub
# or custom port & extra workspaces:
node ./bin/cursor-hub.mjs --hub --hub-port 4401 --add-dir /path/to/repo
```

Open the printed loopback URL (including `#t=<token>`):

```text
http://127.0.0.1:4400/#t=<session-bootstrap-token>
```

The browser tab exchanges `#t=` via `POST /api/auth/bootstrap` for an `HttpOnly; SameSite=Strict` cookie and immediately clears the token fragment from the address bar via `history.replaceState`.

### Remote Access over SSH (`ssh -L`)

Keep local and remote ports identical (Host and Origin headers are validated strictly):

```bash
# Local machine
ssh -L 4400:localhost:4400 user@remote-host

# Remote host
node ./bin/cursor-hub.mjs --hub --hub-port 4400
```

## CLI Subcommands

| Command | Description |
| --- | --- |
| `cursor-hub --hub [--hub-port <port>] [--add-dir <path>]` | Launch the local loopback Web UI |
| `cursor-hub status [--json]` | Show daemon health, auth source, CLI/SDK binaries, processes, workspaces |
| `cursor-hub auth [--json]` | Inspect macOS Keychain, `Cursor Safe Storage`, `auth.json`, `CURSOR_API_KEY` |
| `cursor-hub usage [--json]` | Call `DashboardService/GetCurrentPeriodUsage` + `GetPlanInfo` |
| `cursor-hub models [--json]` | Probe models via CLI, gRPC `AvailableModels`, or fallback catalog |
| `cursor-hub rpc <method> [--json]` | Invoke unary `aiserver.v1` RPC (`GetCurrentPeriodUsage`, `GetPlanInfo`, `GetEmail`, `AvailableModels`) |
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
4. **Cursor.app `state.vscdb`** (`~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`):
   - Plaintext `cursorAuth/accessToken` or encrypted `cursor-safe-storage:v1:<base64>`
   - Decrypts Electron `safeStorage` `v10`/`v11` blobs using Keychain service `"Cursor Safe Storage"` (checking **both** `"Cursor Key"` and legacy `"Cursor"` account names, fixing CodexBar #4880!) with `PBKDF2-HMAC-SHA1("saltysalt", 1003, 16)` + `AES-128-CBC` (IV = 16 spaces).

To store a Cursor API key in macOS Keychain without touching shell history:

```bash
security add-generic-password -U -s "cursor-api-key" -a "cursor-user" -w
```

To read an existing CLI token manually:

```bash
security find-generic-password -s "cursor-access-token" -a "cursor-user" -w
```

## Transports Supported

- **CLI (`grok` / `cursor-agent`)**: Spawns `-p --output-format stream-json [--resume <id>] [--model <id>] [--mode plan|ask] [--effort low|medium|high]`. Includes the print-mode fabricated `AskQuestion` skip guard (hapi #784).
- **ACP (`cursor-agent acp`)**: Detected and selectable in Settings / Composer.
- **Direct Connect-RPC / gRPC (`api2.cursor.sh`)**: Built on native `node:http2` + pure-JS protobuf encoder/decoder + 5-byte Connect envelope framer (`0` raw proto, `1` gzip proto, `2` end/JSON, `3` gzip JSON) + Jyh cipher `x-cursor-checksum` + automatic 401 OAuth refresh (`POST /oauth/token`).
- **Cursor SDK Bridge (`cursor-sdk-bridge`, `sdk.v1`)**: Ready-line handshake parser, bearer token file reader, and `SdkBridgeControlService` / `SdkCursorService` / `SdkAgentService` Connect client.
- **Simulation Mode (`sim`)**: Grounded in real local workspace files and real Git status; explicitly badged `SIMULATED` everywhere.

## Keyboard Shortcuts (Matching `agy --hub`)

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + K` | Command palette |
| `Ctrl/Cmd + Shift + B` | Toggle side panel |
| `Ctrl/Cmd + Alt + O` | Toggle Overview panel |
| `Ctrl/Cmd + Shift + M` | Maximize / restore side panel (shows floating mini-composer) |
| `Ctrl/Cmd + D` | Split conversation view right |
| `Ctrl/Cmd + P` | Open Files browser |
| `Ctrl/Cmd + Shift + T` | Reopen last closed tab |
| `Esc` | Close active modal or autocomplete |

## Running Tests

```bash
npm test
```

Runs `node --test` covering `Cursor Safe Storage` v10/v11 crypto roundtrips, JWT/redaction, Jyh checksum, Connect-RPC 5-byte envelopes, protobuf wire codec, `GetCurrentPeriodUsage` normalization (avoiding `bonusSpend` overage bugs), CLI `stream-json` safety guard, SDK bridge handshake, path-jailed file/customization scanning, real Git diff/stage/commit lifecycle, and end-to-end HTTP loopback security + SSE streaming tests.

## Comparison

See [COMPARISON.md](./COMPARISON.md) for the full feature-by-feature and UI comparison against `agy --hub` and `pengzuhao/agy-hub`.
