<div align="center">

# revilend-code (`rc`)

**Zero-dependency, multi-theme AI coding agent built for Android Termux & desktop terminals.**

![npm](https://img.shields.io/badge/npm-revilend--code-CB3837?style=flat-square&logo=npm&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/Dependencies-0-10B981?style=flat-square)
![Themes](https://img.shields.io/badge/Themes-6-F59E0B?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-38BDF8?style=flat-square)

</div>

Designed for **`~46-col` narrow Android Termux portrait screens** — zero bloated npm installs, TrueColor rounded cards, **6 live-switchable themes**, **10 AI providers + custom `/v1` endpoints**, safe diff approvals, sessions, project memory, live web preview, and Git undo.

```text
  █▀▄ █▀▀   revilend-code v0.4.0
  █▀▄ █     AI coding agent for Termux

╭─ workspace ──────────────────────────────────╮
│  ● AGENT   openrouter · recursive/flint-v…   │
│ dir my-project  git main  ui amber           │
│ /help · /theme · /plan · /serve              │
╰──────────────────────────────────────────────╯
```

## Themes (switch live with `/theme <name>`)

| Theme | Style |
| :--- | :--- |
| `amber` | REVILEND gold & obsidian (default) |
| `cyber` | Neon cyan & electric violet |
| `matrix` | Classic hacker emerald |
| `crimson` | ZULMAT horror crimson |
| `nord` | Calm arctic frost blue |
| `mono` | Clean high-contrast grayscale |

## Install

```bash
# Via npm (after publish)
npm install -g revilend-code

# Or directly from GitHub
npm install -g git+https://github.com/revilend/revilend-code.git

# Try the UI without an API key
rc --demo-ui
rc --demo-ui --theme cyber
```

## Supported Providers (any OpenAI-compatible API)

`openrouter` · `groq` · `gemini` · `openai` · `deepseek` · `mistral` · `alibaba` · `ollama` · `lmstudio` · `custom` (any `/v1` URL).

Config is stored locally with `0600` permissions in `~/.config/revilend-code/config.json` (never committed).

## Tools & Safety

- **`list_files`**, **`read_file`**, **`search_text`**, **`fetch_url`** (read-only)
- **`write_file`**, **`edit_file`**, **`run_bash`** (always prompts `[y] Ha / [N] Yoq` with colored diff preview + automatic `node --check` / `py_compile` diagnostics)
- Strict path-traversal guard blocking edits outside the active project root.

## Commands

| Command | Action |
| :--- | :--- |
| `/plan` · `/agent` | Toggle read-only architect vs editing mode |
| `/theme [name]` | Open theme gallery or switch live |
| `/provider [name]` | List or switch AI provider |
| `/model [id]` | Change active model |
| `/setup` | Interactive provider / API key / custom URL wizard |
| `/serve [port]` | Live web preview (opens via `termux-open-url`) |
| `/save` · `/sessions` · `/resume <id>` | Persistent session history |
| `/compact` | Trim conversation context to last messages |
| `/memory add <rule>` | Append persistent rule to `.revilend/memory.md` |
| `/mcp` | Show configured `.revilend/mcp.json` servers |
| `/diff` · `/undo` · `/commit <msg>` | Git helpers |

## Publish to npm (for maintainer)

```bash
npm login
npm publish --access public
```

## License

MIT License — Built by **REVILEND Studios**
