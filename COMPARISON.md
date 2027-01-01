# Feature & UI Comparison: AGY Hub vs. Cursor Hub (Grok Build)

> **Scope clarification:** In the Antigravity ecosystem, **"agy hub"** refers to two complementary tools:
> 1. **`agy --hub`** — Official Antigravity CLI browser Web UI (`http://localhost:4400`) documented at `https://antigravity.google/docs/cli/hub/`.
> 2. **`pengzuhao/agy-hub`** — Community macOS single-instance AGY Hub daemon manager, workspace auto-discovery, process auditor, and console UI.
>
> **Cursor Hub (Grok Build)** unifies the full core experience of **both**, adapted natively for **Cursor / Grok Build CLI** (`grok` v2.x & `cursor-agent`), **Cursor App Connect-RPC / gRPC (`api2.cursor.sh`)**, and **macOS Keychain authentication**.

---

## 1. Architecture & Transport Comparison

| Dimension | `agy --hub` (Antigravity CLI) | `pengzuhao/agy-hub` | Cursor Hub (Grok Build) |
| --- | --- | --- | --- |
| **Runtime** | Official `agy` binary (`v1.6.0+`) | Node.js 20+ TypeScript + `launchd` | Zero-dep Node.js 22+ ESM (`node:http2`, `node:crypto`) |
| **Bind & Auth** | `127.0.0.1:4400` + `#t=<token>` + Host/Origin check | Loopback reverse proxy on `127.0.0.1:4400` + CSRF bridge | `127.0.0.1:4400` + `#t=<token>` → `HttpOnly; SameSite=Strict` cookie + Host/Origin check |
| **Credential Store** | OS keyring Google OAuth (`~/.gemini/antigravity-cli/`) | In-memory `ANTIGRAVITY_SERVER_CSRF_TOKEN` | macOS Keychain (`cursor-access-token`, `cursor-refresh-token`, `cursor-api-key` for `cursor-user`), `Cursor Safe Storage` v10 (`Cursor Key` & `Cursor`), `~/.cursor/auth.json`, `CURSOR_API_KEY` |
| **Backend Protocol** | Antigravity language server RPCs | Proxies `LanguageServerService` + `ConversationService` | Multi-transport: `grok`/`cursor-agent` CLI (`stream-json`), ACP probe, direct HTTP/2 Connect-RPC (`api2.cursor.sh/aiserver.v1.*`), `cursor-sdk-bridge` (`sdk.v1`), and labeled `SIM` mode |
| **Secret Redaction** | Strips `#t=` from browser URL bar | Regex redacts `#t=`, `--csrf_token`, CSRF, Bearer | Strips `#t=` + regex redacts `#t=`, JWTs, Bearer, `crsr_`, `--csrf_token`, JSON secret fields |

---

## 2. UI Layout & Visual Region Comparison

| UI Region | `agy --hub` / Antigravity App | Cursor Hub (Grok Build) | Notes |
| --- | --- | --- | --- |
| **Left Sidebar Rail** | Collapsible rail, New Conversation, Search/`Cmd+K`, workspace/project grouping, Automations, Plugins, Settings | Collapsible rail (`254px`), `+ New conversation`, `Search & commands (Ctrl+K)`, filters (`All`/`Active`/`Needs you`), project-grouped threads (pin/fork/delete), nav to Workflows/Plugins/Hub/gRPC/Compare, Auth footer pill | Matches layout & information hierarchy closely |
| **Top Bar** | Workspace/title, branch indicator, split/panel toggles | Breadcrumb (`workspace / title`), Git branch pill, live backend badge (`CLI`/`GRPC`/`SIMULATED`), Split (`Ctrl+D`), Theme toggle, Overview (`Ctrl+Alt+O`), Side Panel (`Ctrl+Shift+B`) | Crisp 48px hairline header |
| **Center Chat Canvas** | User/assistant turns, tool call cards, thinking blocks, turn `N files changed` card + `Review`, artifact cards (`Open`/`Proceed`), welcome state | Exact same card hierarchy + streaming SSE updates, collapsible thinking, expandable tool output, `N files changed` → `Review`, inline Plan artifact card with `Open`/`Proceed` | Supports `Comfortable` and `Wide` width + Split View (`Ctrl+D`) |
| **Composer** | Slash `/` commands, `@` mentions, model/effort/mode/permissions pickers, queued inline comment chips, optional quota indicator | `/` slash menu, `@` workspace file autocomplete, Model picker, Effort (`Low/Med/High`), Mode (`Agent/Plan/Ask`), Permissions (`Ask/Smart Auto/Force`), Backend selector, live quota pill, Cloud Send (`&`) trigger, queued comment chips | Matches `agy --hub` ergonomics plus Cursor backend switcher |
| **Overview Panel** | Right rail (`Ctrl+Alt+O`) with `Review (+A -D)`, `Files`, `Terminal`, `Plugins`, dynamic sections (`Subagents`, `Artifacts`, `Modified Files`), `⋮ Customize Sections` | Right rail (`244px`, `Ctrl+Alt+O`) with `Review (+A -D)`, `Files`, `Terminal`, `Plugins`, `gRPC & Auth`, `Hub Daemon`, dynamic collapsible sections + persisted `⋮ Customize Sections` | Identical mental model |
| **Tabbed Side Panel** | Closable/reorderable tabs, resize handle, maximize (`Ctrl+Shift+M`) + floating mini-composer, `+` New Tab, reopen (`Ctrl+Shift+T`) | Closable tabs, drag-resize handle, maximize (`Ctrl+Shift+M`) + floating mini-composer, `+` New Tab launcher, reopen (`Ctrl+Shift+T`) | Matches keyboard shortcuts & tab behavior |
| **Review Pane** | `Uncommitted`/`Branch` compare, `Stacked`/`Split` diff, Hide WS, Search, Stage/Unstage/Discard, inline line `+` comments, Commit dialog + Amend/Push/Auto-msg | Real `git status` & `git diff`, `Uncommitted`/`Branch`, `Stacked`/`Split`, Hide WS, Search, Stage/Unstage/Discard, inline `+` comments queued into chat composer, Commit modal + Suggest/Amend/Push | Powered by real `git` CLI via `execFile` |
| **Files Pane** | File tree, viewer, `Ctrl+P`, refresh, Quote to chat | Path-jailed workspace tree, line-numbered code viewer, `Ctrl+P`, refresh, Quote `@path` to chat | Blocks path traversal (`../../`) |
| **Terminal Pane** | Multi-tab workspace terminal | Multi-tab SSE streaming shell with cwd tracking (`cd`), Stop (`SIGTERM`), Clear | No native PTY addon required |
| **Artifacts Pane** | Rendered Markdown, alerts, Mermaid diagrams, `Preview`/`Code`, Approve/Reject, Refresh, Export PDF | Safe Markdown renderer, GitHub alerts, tables, inline SVG Mermaid flowcharts, `Preview`/`Code`, Approve/Reject, Refresh from disk, Print/Export PDF | Mirrored to `~/.cursor-hub/data/artifacts/` |
| **Themes** | Dark / Light / Auto | Dark (obsidian-graphite `#0f1115`, steel-blue `#4ea1f3` accent) / Light (`#f7f8fa`, `#1b6ec2`) / Auto | Pure Vanilla CSS tokens; zero purple-on-dark cliché |

### Visual Walkthrough

| Dark Mode Workspace (`agy --hub` 3-pane layout) | Artifacts & Inline SVG Mermaid |
| :---: | :---: |
| ![Dark Mode workspace](./docs/screenshots/01-workspace-dark.png) | ![Artifacts and Mermaid](./docs/screenshots/02-plan-artifact-mermaid.png) |

| Split Side-by-Side Git Review | gRPC, Auth & Plan Usage Pools |
| :---: | :---: |
| ![Split diff review](./docs/screenshots/03-review-split-diff.png) | ![gRPC and Auth inspector](./docs/screenshots/04-grpc-auth-inspector.png) |

| Hub Manager (`pengzuhao/agy-hub` parity) | Live Voice Mode (`F6` / Cursor Voice gRPC) |
| :---: | :---: |
| ![Hub Manager](./docs/screenshots/05-hub-manager.png) | ![Live Voice Mode](./docs/screenshots/08-live-voice-mode.png) |

| Light Mode & Built-In Parity Matrix | Scheduled Prompts (`interval` / `cron` / `once`) |
| :---: | :---: |
| ![Light mode parity](./docs/screenshots/07-light-mode-parity.png) | ![Scheduled Prompts](./docs/screenshots/09-scheduled-prompts.png) |

| Browser Terminal UI (TUI) with Voice/Live & Schedules | |
| :---: | :---: |
| ![Web TUI mode](./docs/screenshots/10-web-tui-voice-schedules.png) | |

---

## 3. Feature Parity Matrix

| Feature | `agy --hub` | `pengzuhao/agy-hub` | Cursor Hub (Grok Build) | Status |
| --- | :---: | :---: | :---: | --- |
| Loopback-only HTTP + `#t=` bootstrap | Yes | Yes | Yes | **Parity** |
| Host/Origin validation + `ssh -L` docs | Yes | Yes | Yes | **Parity** |
| Dual Chat UI & TUI + Default UI setting | CLI TUI / `--hub` | No | **Yes (Web Chat + Web TUI + `cursor-hub --tui`)** | **Extended** |
| Scheduled Prompts (`interval` / `cron` / `once`) | `/schedule` | No | **Yes (`PromptScheduler` + Run Now + SSE + CLI)** | **Parity** |
| Project-grouped threads, pin/fork/delete | Yes | No | Yes | **Parity** |
| Split pane (`Ctrl+D`) & Command Palette (`Ctrl+K`) | Yes | No | Yes | **Parity** |
| Slash `/` & `@` file mention menus | Yes | No | Yes | **Parity** |
| Voice Dictation (`F5` / `/voice dictate` / `/record`) | Yes | No | **Yes (`AiService/StreamStt` + Browser/CLI fallback) in Chat & TUI** | **Cursor Native** |
| Live Voice Mode (`F6` / `/voice live` / `Live` button) | Yes | No | **Yes (`MintRealtimeVoiceSecret` → `grok-voice-3.0` WS relay) in Chat & TUI** | **Cursor Native** |
| Git Review diffs + inline comments + Commit/Push | Yes | No | Yes | **Parity** |
| Files tree + code viewer + Quote | Yes | No | Yes | **Parity** |
| Multi-tab Terminal | Yes | No | Yes | **Parity** |
| Markdown Artifacts + Mermaid + Approve/PDF | Yes | No | Yes | **Parity** |
| Plugins / Rules / Skills / MCP inspector | Yes | No | Yes | **Parity** |
| Stray process / stale binary scanner + cleanup | No | Yes | Yes | **Parity** |
| `--add-dir` + workspace auto-discovery + logs | `--add-dir` only | Yes | Yes | **Parity** |
| **Unified `grok 2.0.31` CLI adapter (`whoami`, `--permission-mode`, `agent stdio`)** | N/A | N/A | **Yes** (verified against live `grok 2.0.31`) | **Cursor Native** |
| **macOS Keychain (`cursor-access-token`) + `Cursor Safe Storage` v10 decryption** | N/A | N/A | **Yes** | **Cursor Native** |
| **Connect-RPC / gRPC inspector (`api2.cursor.sh`, Jyh checksum, 5-byte envelope codec)** | N/A | N/A | **Yes** | **Cursor Native** |
| **DashboardService % usage pools (fixes `bonusSpend` inflation)** | `/usage` (5h/weekly) | No | **Yes** (monthly % + On-Demand) | **Cursor Native** |
| **`cursor-sdk-bridge` (`sdk.v1`) manager** | N/A | N/A | **Yes** | **Cursor Native** |
| **CLI `stream-json` AskQuestion skip guard (hapi #784)** | N/A | N/A | **Yes** | **Cursor Native** |
| Embedded side-panel browser / VSIX window reload | Desktop App only | VSIX (`ide-bridge`) | Intentional out-of-scope (matches `agy --hub`) | **Scope Match** |

---

## 4. Known Gaps & Next Steps for Live macOS Use

1. **Full protobuf schema coverage for `StreamUnifiedChatWithTools` tool-call round-trips**: The unary Connect-JSON RPCs (`GetCurrentPeriodUsage`, `GetPlanInfo`, `GetEmail`, `AvailableModels`) and one-shot streaming text decoding work cleanly via pure JS + `node:http2`. Complex bidirectional server-initiated `ClientSideToolV2` round-trips are best run through the **`grok` / `cursor-agent` CLI (`stream-json` / `acp`)** or **`cursor-sdk-bridge` (`sdk.v1`)** backend modes rather than raw reverse-engineered protobuf.
2. **Interactive PTY (`node-pty`)**: The built-in terminal streams stdout/stderr per command and tracks `cwd` without requiring native compilation (`node-gyp`), which ensures zero-failure installs across macOS/Linux; full-screen curses TUIs (`vim`, `htop`) would require adding an optional `node-pty` adapter.
3. **macOS `launchd` plist generation**: Unlike `pengzuhao/agy-hub`, Cursor Hub runs cleanly in the foreground (or `tmux`/`screen`) like `agy --hub`; adding a `com.local.cursor-hub.plist` helper is straightforward if background auto-start on login is desired.
4. **Live testing against a real macOS Keychain & `api2.cursor.sh`**: This build was verified on Linux (where `security` is absent and no Cursor token is present), using synthetic roundtrip crypto tests for Electron `safeStorage` v10 (`1003` iterations on `darwin`), mocked Connect-RPC framing tests, and real Git + HTTP loopback E2E tests. On macOS, enable **Settings → Allow reading `cursor-access-token` from macOS Keychain** (and optionally **Cursor Safe Storage decryption**) to connect to your live account.
