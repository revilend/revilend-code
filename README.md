# revilend-code (`rc`)

![revilend-code demo](./demo.gif)

Zero-dependency, OpenCode-style full-screen TUI AI coding agent built for **Android Termux** and desktop terminals.

[![npm version](https://img.shields.io/npm/v/revilend-code.svg)](https://www.npmjs.com/package/revilend-code)
[![node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Install

```bash
npm install -g revilend-code
```

Run inside any project folder:

```bash
rc
```

## Key Features (`v0.15.0`)

- **OpenCode-style Full-Screen TUI:** Flicker-free alternate screen tuned for narrow **40-col Termux** portrait screens and wide desktop terminals.
- **7 TrueColor Themes (`/themes`):** Live preview with **`midnight`** (OLED obsidian & electric sky), `amber`, `cyber`, `matrix`, `crimson`, `nord`, and `mono`.
- **Smart Model Picker (`/models`):**
  - Cleanly separates **Google** and **OpenRouter** with interactive tabs (`All · ★ · Google · OpenRouter · Free`, switch via `←/→` or `Tab`).
  - Readable model names (`Gemma 4 26B`, `Flint v1.1`, `Nemotron 3 Ultra 550B`) with bottom raw-slug inspector and fixed-column context + `FREE` badges.
  - Filters out non-chat media models (`lyria`, `whisper`, `embedding`, etc.).
  - Press **`*`** to star favorite models (`★` tab & pinned to top).
- **Multi-Provider `apiKeys` (`/connect`):** Save separate masked keys for OpenRouter, Google Gemini, Groq, OpenAI, DeepSeek, Mistral, Alibaba DashScope, Ollama, LM Studio, or any custom OpenAI-compatible `/v1` endpoint.
- **Resilient Streaming & Real Speed Metrics:** SSE streaming with collapsible thinking (`Ctrl+T`), automatic **`429`/`5xx` retry backoff**, and separate **`TTFT` + decode `tok/s`** display.
- **`@file` Context Autocomplete:** Type `@` inside the prompt to fuzzy-pick and auto-attach up to 3 project files.
- **Safe Editing & Rollback:** `Build` / `Plan` / `Ask` modes (`Shift+Tab`), live diff previews before every write, approval prompt (`[y]/[n]/[a]`), and per-turn **`/undo` & `/redo`** file/message snapshots.
- **Termux & Dev Workflows:**
  - **`/doctor`** checks Node, Git, clipboard, saved API keys, MCP servers, and local **Ollama** (`127.0.0.1:11434`).
  - **`/review`** runs local secret-leak detection + AI code review on `git diff`.
  - **`/export [file.md]`** saves the current chat as a clean Markdown report.
  - **`/compact`** compresses older conversation context to save tokens.
  - **`/copy` (`/copy code`)** copies the last reply or code block via `termux-clipboard-set` or OSC 52.
  - **`/lang uz|en`** switches UI & reply language between Uzbek and English.
  - **`/init`** generates `AGENTS.md` with automatic stack detection (`Godot`, `Node.js`, `Python`, `Web`, `Rust`, `CI`).
  - **Zero-dep MCP Client (`/mcp`):** Stdio JSON-RPC 2.0 support (including live Blender MCP).

## Commands

| Command | Description |
| --- | --- |
| `/models` | Search models, switch tabs (`←/→`), star favorites (`*`) |
| `/themes` | Live preview & save one of 7 TrueColor themes |
| `/connect` | Configure provider & masked per-provider API keys |
| `/agents` | Cycle `Build` / `Plan` / `Ask` mode (`Shift+Tab`) |
| `/init [force]` | Generate `AGENTS.md` project guide |
| `/undo` / `/redo` | Roll back or restore the last turn and modified files |
| `/compact` | Summarize older messages to free context window |
| `/copy [code]` | Copy last reply or code block to clipboard |
| `/review` | Secret scan + AI review of `git diff` |
| `/export [name.md]` | Export current session to Markdown |
| `/doctor` | Check Node, Git, clipboard, keys, MCP & Ollama |
| `/lang uz\|en` | Switch language between Uzbek and English |
| `/sessions` / `/save` / `/new` | Manage auto-saved conversations |
| `/mcp [reload]` | Inspect or reconnect MCP servers |
| `/git` / `/diff` / `/serve` | Git status, diff viewer, and Termux live preview |

## Shortcuts

| Key | Action |
| --- | --- |
| `/` or `Ctrl+P` | Live command palette |
| `@` | Attach project file with fuzzy search |
| `Shift+Tab` | Toggle `Build` / `Plan` / `Ask` mode |
| `Ctrl+R` | Search prompt history |
| `Ctrl+T` | Expand / collapse thought blocks |
| `Ctrl+L` | Clear chat (auto-saves current session) |
| `Esc×2` | Abort active streaming request |

## License

MIT — [REVILEND Studios](https://revilend.uz)

## What's New in v0.14.0

- **`RECODE.md` Project Memory** — Automatically loaded into the system prompt alongside `AGENTS.md`.
- **`/resume [name]`** — Instantly reopen your latest (or matching) saved session.
- **`/run <cmd>`** & **`/run fix <cmd>`** — Run a command inside Termux and optionally send errors straight to AI to fix.
- **`/commit`** & **`/commit apply`** — Generate a Conventional Commit message from `git diff` and commit in one step.

## What's New in v0.15.0

- **`/image <path> [prompt]`** — Attach local PNG/JPG/WebP/GIF images (base64) for Gemini & OpenRouter vision models.
- **`/voice`** — Dictate prompts via `termux-speech-to-text` (requires `termux-api`).
- **`/fetch <url>`** — Fetch web docs/pages as clean plain text into chat context.
- **`/todo [add|done|del|clear]`** — Persistent project checklist (`.revilend/todo.json`).
- **`/alias [name <prompt>|del <name>]`** — Save reusable custom slash shortcuts.
- **`/tree [depth] [send]`** — Compact project tree viewer and context attacher.
- **`/grep <text>`** — Fast recursive project text search.
- **`/snapshot [name|list|restore <name>]`** — Lightweight backups for non-git folders.
- **`/sys [role|reset]`** — Custom per-session system prompt role.
- **`/pin <file>`** / **`/unpin <file|all>`** — Pin up to 4 files into persistent context.
- **`/budget <usd|off>`** — Session cost alert threshold.
- **`/branch [title]`** — Fork current chat into a separate session.
- **`/explain <file> [start-end]`** — Focused explanation of a file or line range.
