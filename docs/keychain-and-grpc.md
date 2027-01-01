# macOS Keychain, Connect-RPC / gRPC & SDK Bridge Reference

This guide documents the exact credential stores, cryptographic decryption parameters, header profiles, protobuf framing, and RPC endpoints implemented in [`src/auth.mjs`](../src/auth.mjs), [`src/proto.mjs`](../src/proto.mjs), [`src/grpc-client.mjs`](../src/grpc-client.mjs), and [`src/sdk-bridge.mjs`](../src/sdk-bridge.mjs).

---

## 1. Credential Resolution Order

`resolveAuthCredentials()` checks four sources in order:

1. **`CURSOR_API_KEY` environment variable** — useful for CI/headless scripts or secondary accounts.
2. **macOS Keychain (Cursor / Grok Build CLI login)** — read via `security find-generic-password` (only on `darwin` and when `keychainPromptConsent` is enabled or explicitly requested):
   - Service `cursor-access-token`, account `cursor-user`
   - Service `cursor-refresh-token`, account `cursor-user`
   - Service `cursor-api-key`, account `cursor-user`
3. **`~/.cursor/auth.json`** — written when `AGENT_CLI_CREDENTIAL_STORE=file` or on headless Linux hosts. Override path with `CURSOR_AUTH_FILE`.
4. **Cursor.app SQLite (`state.vscdb`)**:
   - macOS: `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` (also checks `Grok Build`)
   - Linux: `~/.config/Cursor/User/globalStorage/state.vscdb`
   - Windows: `%APPDATA%\Cursor\User\globalStorage\state.vscdb`
   - Reads `ItemTable` keys read-only via WAL-safe `python3` `sqlite3` (fallback `sqlite3 -readonly -json`): `cursorAuth/accessToken`, `cursorAuth/refreshToken`, `cursorAuth/cachedEmail`, `cursorAuth/stripeMembershipType`, `storage.serviceMachineId`.

### Helpful macOS Keychain Commands

```bash
# Inspect CLI login token manually
security find-generic-password -s "cursor-access-token" -a "cursor-user" -w

# Store an API key interactively (avoids shell history)
security add-generic-password -U -s "cursor-api-key" -a "cursor-user" -w

# Check which account name owns Cursor Safe Storage
security find-generic-password -s "Cursor Safe Storage" | grep -E 'acct|svce'

# Clear CLI login items
security delete-generic-password -s "cursor-access-token" -a "cursor-user"
security delete-generic-password -s "cursor-refresh-token" -a "cursor-user"
```

---

## 2. Decrypting Cursor.app `cursor-safe-storage:v1:` Tokens

Cursor desktop `3.27+` / `3.31+` encrypts `cursorAuth/accessToken` and `cursorAuth/refreshToken` at rest using Electron's `safeStorage`:

```text
cursor-safe-storage:v1:<base64( "v10" | AES-128-CBC ciphertext )>
```

Cursor Hub decrypts this in memory (never persisting plaintext tokens) when `allowSafeStorageDecrypt` is enabled:

| Parameter | macOS (`darwin`) | Linux (`libsecret`) |
| --- | --- | --- |
| Key lookup | Keychain service `"Cursor Safe Storage"`, trying account `"Cursor Key"` then `"Cursor"` (handles Electron `<App Name> Key` naming), then service-only | `secret-tool lookup xdg:schema chrome_libsecret_os_crypt_password_v2 application Cursor` |
| KDF | `PBKDF2-HMAC-SHA1` | `PBKDF2-HMAC-SHA1` |
| Salt | `"saltysalt"` | `"saltysalt"` |
| Iterations | `1003` | `1` |
| Key length | `16` bytes | `16` bytes |
| Cipher / IV | `AES-128-CBC`, IV = 16 ASCII spaces (`0x20`) | `AES-128-CBC`, IV = 16 ASCII spaces (`0x20`) |
| Prefix tag | Strip 3-byte `v10` or `v11` prefix before decrypting | Strip 3-byte `v10` or `v11` prefix before decrypting |

WorkOS tokens formatted as `<user_id>::<jwt>` are automatically normalized to the raw JWT before decoding claims or setting `Authorization: Bearer`.

---

## 3. Connect-RPC / gRPC Header Profile (`api2.cursor.sh`)

Every call to `https://api2.cursor.sh/aiserver.v1.*` constructs the full Cursor desktop Connect header profile:

- `authorization: Bearer <jwt>`
- `connect-protocol-version: 1`
- `user-agent: connect-es/1.6.1`
- `x-amzn-trace-id: Root=<request_uuid>`
- `x-client-key: sha256(token)`
- `x-session-id: uuidv5(DNS, token)`
- `x-cursor-checksum: <base64url(jyh(floor(nowMs / 1e6)))><machineId>`
  - Packs the 6 big-endian bytes of `floor(Date.now() / 1_000_000)`, applies the rolling cipher `b[i] = ((b[i] ^ t) + i) & 0xff` starting from `t = 165`, encodes with URL-safe unpadded base64, and appends `storage.serviceMachineId` (or `sha256(token + "machineId")`).
- `x-cursor-client-version`, `x-cursor-client-type: ide`, `x-cursor-client-os`, `x-cursor-client-arch`, `x-cursor-client-os-version`, `x-cursor-client-device-type: desktop`, `x-cursor-config-version`, `x-cursor-timezone`, `x-ghost-mode`, `x-new-onboarding-completed`, `x-request-id`.

### 5-Byte Connect Envelope Framing

Streaming payloads use Connect's 5-byte prefix `[flags:1][length:4BE][payload]`:

| Flag | Meaning |
| --- | --- |
| `0` | Raw protobuf message |
| `1` | Gzip-compressed protobuf message |
| `2` | End-stream / raw JSON trailer message |
| `3` | Gzip-compressed JSON trailer message |

You can test encoding/decoding envelopes interactively inside **gRPC & Auth → 5-Byte Connect Envelope Codec**.

---

## 4. Supported RPC Endpoints

| Method | Endpoint | Notes |
| --- | --- | --- |
| Current period usage | `POST /aiserver.v1.DashboardService/GetCurrentPeriodUsage` | Connect-JSON `{}`. Returns `planUsage` (`autoPercentUsed`, `apiPercentUsed`, `totalPercentUsed`, `includedSpend`, `bonusSpend`, `totalSpend`, `limit`, `remaining`), `spendLimitUsage`, `billingCycleStart`, `billingCycleEnd`. |
| Plan metadata | `POST /aiserver.v1.DashboardService/GetPlanInfo` | Connect-JSON `{}`. Returns `planName`, `price`, `tier`. |
| Account email | `POST /aiserver.v1.AuthService/GetEmail` | Connect-JSON `{}`. |
| Model catalog | `POST /aiserver.v1.AiService/AvailableModels` | Account-scoped available models. |
| Streaming chat | `POST /aiserver.v1.ChatService/StreamUnifiedChatWithTools` | HTTP/2 (`node:http2`) `application/connect+proto` with pure-JS protobuf encoding and gzip-aware envelope decoding. |
| Voice status | `POST /aiserver.v1.AiService/GetRealtimeVoice` | Connect-JSON `{}`. Returns `{ voiceId: "ara", voiceChat: "VOICE_CHAT_STATE_ON" }`. |
| Mint live voice secret | `POST /aiserver.v1.AiService/MintRealtimeVoiceSecret` | Connect-JSON `{ surface: "desk", language: "en" }`. Returns `{ clientSecret, model: "grok-voice-3.0", websocketUrl, voiceId, idleSeconds }`. `clientSecret` is kept strictly server-side by `src/realtime-voice.mjs`. |
| Streaming dictation | `POST /aiserver.v1.AiService/StreamStt` | **Primary dictation path.** HTTP/2 (`node:http2`) BiDi `application/connect+json` with 5-byte envelopes (`config` → `audio.pcm16` 16 kHz mono → `control: TYPE_STOP` → `flags=0x02 {}`). |
| Unary dictation | `POST /aiserver.v1.AiService/TranscribeAudio` | Optional `application/proto` (`bytes audio = 1; string mime_type = 2; optional string language = 3`). Note: may return `401 "Upgrade to Pro."` on non-Pro accounts. |
| Unary TTS | `POST /aiserver.v1.AiService/TextToSpeech` | Optional `application/proto` (`string text = 1; optional string voice_id = 2; optional string language = 3; optional float speed = 4; optional bool with_timestamps = 5`). May return `401 "Upgrade to Pro."`. |
| OAuth refresh | `POST /oauth/token` | JSON `{ grant_type: "refresh_token", client_id: "KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB", refresh_token }`. Automatically retried on HTTP `401`. |

### Avoiding the `bonusSpend` Inflation Bug

On individual Pro/Pro+/Ultra and Team seats, `planUsage.totalSpend` equals `includedSpend + bonusSpend` — comparing `totalSpend` against `limit` can erroneously display `286%–600%` overage. `normalizeUsageResponse()` prioritizes `autoPercentUsed` (**Cursor Models**) and `apiPercentUsed` (**Other Models / API Pool**) alongside `spendLimitUsage.individualLimit` / `individualRemaining` (**On-Demand**), matching the official Cursor web dashboard.

---

## 5. Cursor Voice gRPC & xAI Realtime WebSocket Relay

Cursor Hub implements **two independent voice channels** matching Cursor desktop (`src/realtime-voice.mjs`, `src/grpc-client.mjs`, `src/public/voice.js`):

1. **Voice Dictation (`F5` / `Ctrl+Shift+Space` / `/voice dictate`):**
   - Captures **16 kHz mono PCM16** in the browser via Web Audio and POSTs chunks to `POST /api/voice/stream-stt`.
   - The Node server opens HTTP/2 `POST https://api2.cursor.sh/aiserver.v1.AiService/StreamStt` (`content-type: application/connect+json`, `connect-protocol-version: 1`) and writes:
     1. `{"config":{"language":"en"}}` (`flags=0x00`)
     2. `{"audio":{"pcm16":"<base64>"}}` × N (`flags=0x00`)
     3. `{"control":{"type":"TYPE_STOP"}}` (`flags=0x00`)
     4. `{}` (`flags=0x02`, end-stream)
   - Decodes partial and final (`KIND_FINAL`) transcript frames; falls back cleanly to browser `SpeechRecognition` when unauthenticated.
2. **Two-Way Live Voice Mode (`F6` / `Live` pill / `/voice live`):**
   - Browser calls `POST /api/voice/realtime/start`; the server calls `AiService/MintRealtimeVoiceSecret` and opens a server-side WebSocket (Node 22 global `WebSocket`) to `wss://api.x.ai/v1/realtime?...&model=grok-voice-3.0` using subprotocol `xai-client-secret.<clientSecret>`.
   - **Security:** `clientSecret` never leaves the server (and `redactSensitive()` scrubs both `"clientSecret"` JSON fields and `xai-client-secret.*` strings). Browser interacts strictly via loopback SSE (`GET /api/voice/realtime/:id/events`) and POST (`/audio`, `/text`, `/tool-output`, `/interrupt`, `DELETE`).
   - Sends `session.update` with `format: { type: "audio/pcm", rate: 24000 }` objects (NOT `"pcm16"` string), `transcription.model: "grok-transcribe"`, and a `send_task` function tool so spoken coding requests execute inside the active Hub thread and speak the result back.
   - Note: On networks where `api.x.ai` system DNS is poisoned or blocked, configure an appropriate system DNS/DoH resolver or proxy before starting Live Voice.
3. **Optional Pro-Gated Unary RPCs:**
   - `POST /api/voice/transcribe` (`TranscribeAudio`) and `POST /api/voice/tts` (`TextToSpeech`) use exact `application/proto` field encodings; `401 "Upgrade to Pro."` errors return `upgradeRequired: true` and transparently fall back to `StreamStt` / browser `speechSynthesis`.

---

## 6. `cursor-sdk-bridge` (`sdk.v1`)

`src/sdk-bridge.mjs` implements the ready-line discovery handshake documented by `cursor/sdk-bridge`:

```text
cursor-sdk-bridge ready {"schemaVersion":1,"transport":"tcp","protocol":"connect","host":"127.0.0.1","port":49152,"authTokenFile":"..."}
```

Once parsed, Cursor Hub validates `schemaVersion === 1`, `transport === "tcp"`, and `protocol === "connect"`, reads the loopback bearer token file, and exposes Connect calls for `SdkBridgeControlService`, `SdkCursorService`, and `SdkAgentService`.
