// Zero-dependency full-screen OpenCode-style TUI engine for Android Termux & Desktop.

import { RST, BOLD, DIM, THEMES, getTheme } from "./themes.js";
import { PROVIDERS, buildModelItem, fetchModels, guessContextLength, maskApiKey, prettifyModelName } from "./providers.js";

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(s) {
  return String(s || "").replace(ANSI_RE, "");
}

export function visLen(s) {
  return stripAnsi(s).length;
}

export function truncPlain(s, max) {
  const str = String(s || "");
  if (max <= 0) return "";
  if (str.length <= max) return str;
  if (max === 1) return "…";
  return str.slice(0, max - 1) + "…";
}

export function padPlain(s, width) {
  const str = truncPlain(s, width);
  return str + " ".repeat(Math.max(0, width - str.length));
}

export function wrapWords(text, width) {
  const w = Math.max(12, width);
  const out = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    if (!rawLine) {
      out.push("");
      continue;
    }
    const words = rawLine.split(" ");
    let cur = "";
    for (const word of words) {
      if (word.length > w) {
        if (cur) {
          out.push(cur);
          cur = "";
        }
        for (let i = 0; i < word.length; i += w) {
          out.push(word.slice(i, i + w));
        }
        continue;
      }
      const next = cur ? `${cur} ${word}` : word;
      if (next.length > w) {
        out.push(cur);
        cur = word;
      } else {
        cur = next;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

function centerRow(content, width, visibleLen) {
  const pad = Math.max(0, Math.floor((width - visibleLen) / 2));
  return " ".repeat(pad) + content;
}


export function formatTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}K`;
  return String(Math.round(num));
}

export function formatCost(usd) {
  const val = Number(usd || 0);
  if (val <= 0) return "$0.00";
  if (val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}


function styleInlineMd(line, theme) {
  const AMBER = "\x1b[38;2;245;158;11m";
  let out = String(line || "").replace(/<br\s*\/?>/gi, " ");
  // Inline `code` — crisp OpenCode-style accent text without boxy gray background
  out = out.replace(/`([^`]+)`/g, (_, c) => `${theme.accent}${c}${RST}${theme.text}`);
  // **bold** — bright colored emphasis for keys/headings like MEP:, Files, Totals
  out = out.replace(/\*\*([^*]+)\*\*/g, (_, b) => `${BOLD}${theme.primarySoft}${b}${RST}${theme.text}`);
  // *italic* (avoid touching lone multiplication like 2*2)
  out = out.replace(/(^|\s)\*([^\s*][^*]*?)\*(?=\s|$|[.,!?:;])/g, (_, pre, it) => `${pre}\x1b[3m${theme.sub}${it}${RST}${theme.text}`);
  // Subtle status keyword coloring (only standalone uppercase tokens)
  out = out.replace(/\b(PASS|PASSED|OK)\b/g, `${BOLD}${theme.ok}$1${RST}${theme.text}`);
  out = out.replace(/\b(FAIL|FAILED|ERROR)\b/g, `${BOLD}${theme.err}$1${RST}${theme.text}`);
  out = out.replace(/\b(WARN|WARNING)\b/g, `${BOLD}${AMBER}$1${RST}${theme.text}`);
  return out;
}

function stripMdInline(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\\\|/g, "|")
    .trim();
}

function isTableSepLine(line) {
  const t = String(line || "").trim();
  if (!t.includes("|")) return false;
  const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableRow(line) {
  const sentinel = "\u0000PIPE\u0000";
  const t = String(line || "").trim().replace(/\\\|/g, sentinel);
  const inner = t.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((c) => c.replace(new RegExp(sentinel, "g"), "|").trim());
}

function renderMdTable(headerRaw, bodyRaws, width, theme) {
  const headers = parseTableRow(headerRaw).map(stripMdInline);
  const rows = bodyRaws.map((r) => parseTableRow(r).map(stripMdInline));
  const cols = headers.length;
  if (cols < 2) return [];
  const normRows = rows.map((r) => {
    const out = r.slice(0, cols);
    while (out.length < cols) out.push("");
    return out;
  });

  // Natural column widths
  const maxW = headers.map((h, ci) => {
    let m = h.length;
    for (const r of normRows) m = Math.max(m, (r[ci] || "").length);
    return m;
  });
  const totalBoxW = maxW.reduce((a, b) => a + b, 0) + (cols * 3) + 1;

  // Wide mode: crisp Unicode box table
  if (totalBoxW <= Math.max(20, width)) {
    const out = [];
    const top = "┌" + maxW.map((w) => "─".repeat(w + 2)).join("┬") + "┐";
    const mid = "├" + maxW.map((w) => "─".repeat(w + 2)).join("┼") + "┤";
    const bot = "└" + maxW.map((w) => "─".repeat(w + 2)).join("┴") + "┘";
    out.push(`  ${theme.border}${top}${RST}`);
    const hLine = headers.map((h, ci) => ` ${BOLD}${theme.primary}${h.padEnd(maxW[ci])}${RST} `).join(`${theme.border}│${RST}`);
    out.push(`  ${theme.border}│${RST}${hLine}${theme.border}│${RST}`);
    out.push(`  ${theme.border}${mid}${RST}`);
    for (const r of normRows) {
      const rLine = r.map((c, ci) => {
        const padded = (c || "").padEnd(maxW[ci]);
        const col = ci === 0 ? `${BOLD}${theme.primarySoft}` : theme.text;
        return ` ${col}${ci === 0 ? padded : styleInlineMd(padded, theme)}${RST} `;
      }).join(`${theme.border}│${RST}`);
      out.push(`  ${theme.border}│${RST}${rLine}${theme.border}│${RST}`);
    }
    out.push(`  ${theme.border}${bot}${RST}`);
    return out;
  }

  // Narrow phone mode: clean stacked cards (zero broken pipes!)
  const out = [];
  const innerW = Math.max(16, width - 4);
  for (let ri = 0; ri < normRows.length; ri++) {
    const r = normRows[ri];
    const titleText = r[0] || `#${ri + 1}`;
    const shortTitle = truncPlain(titleText, Math.max(8, innerW - 2));
    const fill = Math.max(1, width - 4 - shortTitle.length);
    out.push(`  ${theme.border}╭─${RST} ${BOLD}${theme.primary}${shortTitle}${RST} ${theme.border}${"─".repeat(fill)}╮${RST}`);
    for (let ci = 1; ci < cols; ci++) {
      const val = r[ci];
      if (!val) continue;
      const label = headers[ci] ? `${headers[ci]}: ` : "";
      const wrapped = wrapWords(`${label}${val}`, innerW);
      wrapped.forEach((wl, idx) => {
        if (idx === 0 && label && wl.startsWith(label)) {
          const rest = wl.slice(label.length);
          out.push(`  ${theme.border}│${RST} ${theme.primarySoft}${label}${RST}${theme.text}${styleInlineMd(rest, theme)}${RST}`);
        } else {
          out.push(`  ${theme.border}│${RST} ${theme.text}${styleInlineMd(wl, theme)}${RST}`);
        }
      });
    }
    out.push(`  ${theme.border}╰${"─".repeat(Math.max(4, width - 1))}╯${RST}`);
  }
  return out;
}

function renderMdBlock(text, width, theme) {
  const out = [];
  const rawLines = String(text || "").split(/\r?\n/);
  let inCode = false;
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      if (inCode) {
        const lang = trimmed.slice(3).trim();
        const tag = lang ? ` ${lang} ` : "";
        const fill = Math.max(2, width - 2 - tag.length);
        out.push(`  ${theme.border}╭─${theme.accent}${tag}${theme.border}${"─".repeat(fill)}╮${RST}`);
      } else {
        out.push(`  ${theme.border}╰${"─".repeat(Math.max(2, width - 1))}╯${RST}`);
      }
      continue;
    }
    if (inCode) {
      const code = truncPlain(raw, Math.max(8, width - 4));
      out.push(`  ${theme.border}│${RST} ${theme.primarySoft}${code}${RST}`);
      continue;
    }
    if (/^(?:---+|\*\*\*+)$/.test(trimmed)) {
      out.push(`  ${theme.border}${"─".repeat(Math.max(8, Math.min(width, 48)))}${RST}`);
      continue;
    }
    if (trimmed.includes("|") && i + 1 < rawLines.length && isTableSepLine(rawLines[i + 1])) {
      const headerRaw = raw;
      const bodyRaws = [];
      let j = i + 2;
      while (j < rawLines.length) {
        const nextT = rawLines[j].trim();
        if (!nextT || !nextT.includes("|") || /^```/.test(nextT)) break;
        bodyRaws.push(rawLines[j]);
        j++;
      }
      if (bodyRaws.length > 0) {
        out.push(...renderMdTable(headerRaw, bodyRaws, width, theme));
        i = j - 1;
        continue;
      }
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      const h = trimmed.replace(/^#{1,3}\s+/, "");
      for (const l of wrapWords(h, width)) {
        out.push(`  ${BOLD}${theme.primary}${l}${RST}`);
      }
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      const itemText = trimmed.replace(/^[-*]\s+/, "");
      const wrapped = wrapWords(itemText, Math.max(10, width - 2));
      wrapped.forEach((wl, idx) => {
        const lead = idx === 0 ? `${theme.accent}•${RST} ` : "  ";
        out.push(`  ${lead}${theme.text}${styleInlineMd(wl, theme)}${RST}`);
      });
      continue;
    }
    const numMatch = trimmed.match(/^(\d+\.)\s+(.*)$/);
    if (numMatch) {
      const marker = numMatch[1];
      const itemText = numMatch[2];
      const indent = " ".repeat(marker.length + 1);
      const wrapped = wrapWords(itemText, Math.max(10, width - marker.length - 1));
      wrapped.forEach((wl, idx) => {
        const lead = idx === 0 ? `${BOLD}${theme.accent}${marker}${RST} ` : indent;
        out.push(`  ${lead}${theme.text}${styleInlineMd(wl, theme)}${RST}`);
      });
      continue;
    }
    if (!trimmed) {
      out.push("");
      continue;
    }
    // Wrap plain text with ** stripped for accurate column widths, then re-wrap smartly if needed
    for (const wl of wrapWords(raw, width)) {
      out.push(`  ${theme.text}${styleInlineMd(wl, theme)}${RST}`);
    }
  }
  return out;
}

export const SLASH_COMMANDS = [
  { cmd: "/models", desc: "Switch AI model (live search)" },
  { cmd: "/themes", desc: "Switch UI color theme" },
  { cmd: "/connect", desc: "Provider & masked API key" },
  { cmd: "/agents", desc: "Switch mode (Build/Plan/Ask)" },
  { cmd: "/init", desc: "Generate AGENTS.md project map" },
  { cmd: "/compact", desc: "Compress older chat context" },
  { cmd: "/copy", desc: "Copy last reply (or /copy code)" },
  { cmd: "/review", desc: "Secret scan + AI git diff review" },
  { cmd: "/export", desc: "Export chat to Markdown file" },
  { cmd: "/doctor", desc: "Check Node, Git, keys, MCP & Ollama" },
  { cmd: "/lang", desc: "Switch language (uz | en)" },
  { cmd: "/resume", desc: "Resume latest or named session" },
  { cmd: "/run", desc: "Run shell command (or /run fix ...)" },
  { cmd: "/commit", desc: "AI git commit message (/commit apply)" },
  { cmd: "/image", desc: "Attach image for vision models" },
  { cmd: "/voice", desc: "Voice prompt (termux-speech-to-text)" },
  { cmd: "/fetch", desc: "Fetch URL text into chat context" },
  { cmd: "/todo", desc: "Project checklist (add/done/del)" },
  { cmd: "/alias", desc: "Custom prompt shortcuts" },
  { cmd: "/tree", desc: "Show directory tree (/tree send)" },
  { cmd: "/grep", desc: "Fast text search across project" },
  { cmd: "/snapshot", desc: "Backup/restore without git" },
  { cmd: "/sys", desc: "Custom session system role" },
  { cmd: "/pin", desc: "Pin file to persistent context" },
  { cmd: "/unpin", desc: "Unpin file (or /unpin all)" },
  { cmd: "/budget", desc: "Session cost limit alert (USD)" },
  { cmd: "/branch", desc: "Fork current chat session" },
  { cmd: "/explain", desc: "Explain file or line range" },
  { cmd: "/undo", desc: "Undo last turn & restore files" },
  { cmd: "/redo", desc: "Redo last undone turn" },
  { cmd: "/new", desc: "New chat (auto-saves current)" },
  { cmd: "/sessions", desc: "Open / switch saved chats" },
  { cmd: "/save", desc: "Save or rename current chat" },
  { cmd: "/clear", desc: "New chat (auto-saves current)" },
  { cmd: "/cd", desc: "Show or change directory" },
  { cmd: "/diff", desc: "Show git diff preview" },
  { cmd: "/git", desc: "Show git status" },
  { cmd: "/mcp", desc: "List MCP server configs" },
  { cmd: "/serve", desc: "Start Termux live preview" },
  { cmd: "/think", desc: "Toggle live thinking trace" },
  { cmd: "/stats", desc: "Tokens, cost & context meter" },
  { cmd: "/status", desc: "Show active config & dir" },
  { cmd: "/help", desc: "Keyboard shortcuts & help" },
  { cmd: "/exit", desc: "Exit revilend-code" },
];

export const MODES = [
  { id: "build", label: "Build", note: "Edit files & bash (approval)" },
  { id: "plan", label: "Plan", note: "Read-only inspection & plan" },
  { id: "ask", label: "Ask", note: "Fast chat without tools" },
];

function wordmarkLines(theme, cols) {
  if (cols >= 50) {
    // Sleek compact Unicode wordmark inspired by OpenCode
    const line1 = `${theme.sub}revilend${RST} ${BOLD}${theme.primary}code${RST}`;
    const v1 = "revilend code".length;
    const rule = `${theme.border}${"━".repeat(Math.min(28, cols - 8))}${RST}`;
    const vRule = Math.min(28, cols - 8);
    const sub = `${DIM}${theme.sub}Termux · Multi-Provider AI Agent${RST}`;
    const vSub = "Termux · Multi-Provider AI Agent".length;
    return [
      centerRow(line1, cols, v1),
      centerRow(rule, cols, vRule),
      centerRow(sub, cols, vSub),
    ];
  }
  const title = `${theme.sub}revilend${RST} ${BOLD}${theme.primary}code${RST}`;
  const sub = `${DIM}${theme.sub}AI coding agent · Termux${RST}`;
  return [
    centerRow(title, cols, "revilend code".length),
    centerRow(sub, cols, "AI coding agent · Termux".length),
  ];
}

function buildBigWordmark(theme, cols) {
  // Exact OpenCode-feel blocky clean two-tone wordmark when wide enough
  if (cols >= 56) {
    const a = ["█▀▀▄ █▀▀ ▀█ █ ▀█▀ █   █▀▀ █▄ █ █▀▄", "█▄▄▀ █▀▀  █▄█  █  █   █▀▀ █ ▀█ █ █", "▀  ▀ ▀▀▀   ▀  ▀▀▀ ▀▀▀ ▀▀▀ ▀  ▀ ▀▀ "];
    const b = [" █▀▀ █▀▀█ █▀▀▄ █▀▀", " █   █  █ █  █ █▀▀", " ▀▀▀ ▀▀▀▀ ▀▀▀  ▀▀▀"];
    return a.map((l, i) => {
      const full = `${theme.sub}${l}${RST}${BOLD}${theme.text}${b[i]}${RST}`;
      return centerRow(full, cols, l.length + b[i].length);
    });
  }
  // Portrait Termux (40-55 cols): ultra-crisp 2-row "RC" + "revilend code" wordmark
  const rows = [
    `${theme.sub}█▀▀▄ █▀▀${RST} ${BOLD}${theme.primary}█▀▀ █▀▀█ █▀▀▄ █▀▀${RST}`,
    `${theme.sub}█▄▄▀ █▀▀${RST} ${BOLD}${theme.text}█   █  █ █  █ █▀▀${RST}`,
    `${theme.sub}▀  ▀ ▀▀▀${RST} ${BOLD}${theme.text}▀▀▀ ▀▀▀▀ ▀▀▀  ▀▀▀${RST}`,
  ];
  const rawW = "█▀▀▄ █▀▀ █▀▀ █▀▀█ █▀▀▄ █▀▀".length;
  if (cols >= rawW + 4) {
    return rows.map((r) => centerRow(r, cols, rawW));
  }
  return wordmarkLines(theme, cols);
}

export class FullScreenTUI {
  constructor(handlers) {
    this.handlers = handlers;
    this.active = false;
    this.input = "";
    this.cursor = 0;
    this.modeIdx = 0; // 0=build, 1=plan, 2=ask
    this.messages = []; // { role: 'user'|'assistant'|'tool'|'system'|'diff', title?, text }
    this.busy = false;
    this.busyFrame = 0;
    this.busyLabel = "Fikrlayapman...";
    this.busyTimer = null;

    // Palette & modals
    this.paletteOpen = false;
    this.paletteIdx = 0;
    this.fileMenuOpen = false;
    this.fileMenuIdx = 0;
    this.fileCache = null;
    this.modal = null; // { type, query, idx, items, step?, draft?, status? }
    this.confirmState = null; // { label, detail, resolve }
    this.modelCache = null;
    this.scrollOffset = 0;
    this._resizeTimer = null;
    this.resizeHandler = () => {
      if (this._resizeTimer) clearTimeout(this._resizeTimer);
      this.render();
      this._resizeTimer = setTimeout(() => { this._resizeTimer = null; this.render(); }, 120);
    };
    this.dataHandler = (buf) => this.onKey(buf);
    this.statusFlash = "";
    this.lastEscAt = 0;
    this.thinkExpanded = false;
    this.questionState = null;
    this.usage = { inTokens: 0, outTokens: 0, ctxTokens: 0, costUsd: 0, requests: 0 };
    this.statusFlashTimer = null;
  }

  get mode() {
    return MODES[this.modeIdx];
  }

  get theme() {
    return getTheme(this.handlers.getConfig().theme);
  }

  flash(msg, ms = 2600) {
    this.statusFlash = msg;
    if (this.statusFlashTimer) clearTimeout(this.statusFlashTimer);
    this.statusFlashTimer = setTimeout(() => {
      this.statusFlash = "";
      this.render();
    }, ms);
    this.render();
  }

  startBusy(label = "Javob yozilmoqda...") {
    this.busy = true;
    this.busyLabel = label;
    this.busyFrame = 0;
    if (this.busyTimer) clearInterval(this.busyTimer);
    this.busyTimer = setInterval(() => {
      this.busyFrame = (this.busyFrame + 1) % 8;
      this.render();
    }, 110);
    this.render();
  }

  stopBusy() {
    this.busy = false;
    if (this.busyTimer) {
      clearInterval(this.busyTimer);
      this.busyTimer = null;
    }
    this.render();
  }

  setUsage(u) {
    this.usage = { ...this.usage, ...u };
    this.render();
  }

  addMessage(msg) {
    this.messages.push(msg);
    this.scrollOffset = 0;
    this.render();
  }

  upsertMessage(id, msg) {
    const existing = this.messages.find((m) => m.id === id);
    if (existing) {
      Object.assign(existing, msg);
    } else {
      this.messages.push({ id, ...msg });
    }
    this.scrollOffset = 0;
    this.render();
  }

  askConfirm(label, detail) {
    return new Promise((resolve) => {
      this.confirmState = { label, detail, resolve };
      this.render();
    });
  }

  askQuestion(question, options = []) {
    return new Promise((resolve) => {
      const list = (Array.isArray(options) ? options : []).slice(0, 5);
      this.questionState = { question, options: list, idx: 0, resolve };
      this.render();
    });
  }

  start() {
    this.active = true;
    process.stdout.write("\x1b[?1049h\x1b[?25l");
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on("data", this.dataHandler);
    process.stdout.on("resize", this.resizeHandler);
    process.on("SIGWINCH", this.resizeHandler);
    this.render();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.busyTimer) clearInterval(this.busyTimer);
    if (this.statusFlashTimer) clearTimeout(this.statusFlashTimer);
    if (this._resizeTimer) clearTimeout(this._resizeTimer);
    process.stdout.removeListener("resize", this.resizeHandler);
    process.removeListener("SIGWINCH", this.resizeHandler);
    process.stdin.removeListener("data", this.dataHandler);
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
    }
    process.stdin.pause();
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  }

  getFilteredCommands() {
    const q = this.input.trim().toLowerCase();
    if (!q.startsWith("/") || q === "/") return SLASH_COMMANDS;
    const bare = q.slice(1);
    const prefix = SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(q));
    const sub = SLASH_COMMANDS.filter(
      (c) => !prefix.includes(c) && c.cmd.toLowerCase().includes(bare)
    );
    if (prefix.length || sub.length) return [...prefix, ...sub];
    return SLASH_COMMANDS.filter((c) => c.desc.toLowerCase().includes(bare));
  }

  getActiveMention() {
    const m = String(this.input || "").match(/(?:^|\s)@([A-Za-z0-9._/\-]*)$/);
    return m ? m[1] : null;
  }

  getFilteredFiles() {
    const q = this.getActiveMention();
    if (q === null) return [];
    if (!this.fileCache) {
      this.fileCache = this.handlers.getProjectFiles ? this.handlers.getProjectFiles() : [];
    }
    const low = q.toLowerCase();
    const list = low
      ? this.fileCache.filter((f) => f.toLowerCase().includes(low))
      : this.fileCache;
    return list.slice(0, 7);
  }

  syncInputPopups() {
    this.paletteOpen = this.input.startsWith("/") && !this.input.includes(" ");
    this.fileMenuOpen = !this.paletteOpen && this.getActiveMention() !== null;
    if (this.fileMenuOpen) this.fileCache = this.handlers.getProjectFiles ? this.handlers.getProjectFiles() : [];
  }

  openHistoryModal() {
    const hist = this.handlers.listHistory ? this.handlers.listHistory() : [];
    this.modal = {
      type: "history",
      query: "",
      idx: 0,
      items: hist.map((text, i) => ({ id: String(i), title: text })),
    };
    this.paletteOpen = false;
    this.fileMenuOpen = false;
    this.render();
  }

  openModelsModal() {
    const cfg = this.handlers.getConfig();
    const curated = (PROVIDERS[cfg.provider]?.curated || []).map((id) =>
      buildModelItem(id, {
        provider: cfg.provider,
        free: id.includes(":free") || cfg.provider === "ollama" || cfg.provider === "lmstudio",
      })
    );
    const initial = this.modelCache && this.modelCache.provider === cfg.provider ? this.modelCache.items : curated;
    this.modal = {
      type: "models",
      query: "",
      idx: 0,
      tab: "all",
      provider: cfg.provider,
      items: initial,
      status: "Loading…",
    };
    this.paletteOpen = false;
    this.render();

    fetchModels(cfg).then((items) => {
      if (!this.modal || this.modal.type !== "models") return;
      this.modelCache = { provider: cfg.provider, items };
      this.modal.items = items;
      this.modal.status = `${items.length} models`;
      this.modal.idx = Math.min(this.modal.idx, Math.max(0, this.getModalFiltered().length - 1));
      this.render();
    });
  }

  getModelTabs() {
    const m = this.modal;
    if (!m || m.type !== "models") return [];
    const items = m.items || [];
    const hasGoogle = items.some((it) => it.bucket === "google");
    const nonGoogle = items.filter((it) => it.bucket !== "google");
    const pLabel = PROVIDERS[m.provider]?.label || m.provider || "Other";
    const favs = new Set(this.handlers.getConfig().favoriteModels || []);
    const tabs = [{ id: "all", label: "All" }];
    if (items.some((it) => favs.has(it.id))) tabs.push({ id: "fav", label: "★" });
    if (hasGoogle) tabs.push({ id: "google", label: "Google" });
    if (nonGoogle.length && hasGoogle) {
      tabs.push({ id: "other", label: m.provider === "openrouter" ? "OpenRouter" : pLabel });
    }
    if (items.some((it) => it.free)) tabs.push({ id: "free", label: "Free" });
    return tabs;
  }

  openThemesModal() {
    const cfg = this.handlers.getConfig();
    const names = Object.keys(THEMES);
    const idx = Math.max(0, names.indexOf(cfg.theme));
    this.modal = {
      type: "themes",
      query: "",
      idx,
      origTheme: cfg.theme,
      items: names.map((name) => ({ id: name, desc: THEMES[name].desc })),
    };
    this.paletteOpen = false;
    this.render();
  }

  openConnectModal() {
    const cfg = this.handlers.getConfig();
    const keys = Object.keys(PROVIDERS);
    this.modal = {
      type: "connect",
      step: "provider",
      idx: Math.max(0, keys.indexOf(cfg.provider)),
      query: "",
      items: keys.map((k) => ({ id: k, label: PROVIDERS[k].label, note: PROVIDERS[k].note })),
      draft: {
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        apiKey: "",
      },
    };
    this.paletteOpen = false;
    this.render();
  }

  openSessionsModal() {
    const list = this.handlers.listSessions();
    this.modal = {
      type: "sessions",
      query: "",
      idx: 0,
      items: list.map((item) =>
        typeof item === "string"
          ? { id: item, title: item, updatedAt: "", count: 0 }
          : {
              id: item.id,
              title: item.title || item.id,
              updatedAt: item.updatedAt || "",
              count: item.count || 0,
              model: item.model || "",
            }
      ),
    };
    this.paletteOpen = false;
    this.render();
  }

  openHelpModal() {
    this.modal = { type: "help", query: "", idx: 0, items: [] };
    this.paletteOpen = false;
    this.render();
  }

  getModalFiltered() {
    if (!this.modal) return [];
    let base = this.modal.items || [];
    if (this.modal.type === "models") {
      const tab = this.modal.tab || "all";
      const favs = new Set(this.handlers.getConfig().favoriteModels || []);
      if (tab === "fav") base = base.filter((it) => favs.has(it.id));
      else if (tab === "google") base = base.filter((it) => it.bucket === "google");
      else if (tab === "other") base = base.filter((it) => it.bucket !== "google");
      else if (tab === "free") base = base.filter((it) => it.free);
    }
    const q = (this.modal.query || "").trim().toLowerCase();
    if (q) {
      base = base.filter(
        (it) =>
          String(it.id || "").toLowerCase().includes(q) ||
          String(it.displayName || "").toLowerCase().includes(q) ||
          String(it.vendorLabel || "").toLowerCase().includes(q) ||
          String(it.group || "").toLowerCase().includes(q) ||
          String(it.title || "").toLowerCase().includes(q) ||
          String(it.label || "").toLowerCase().includes(q) ||
          String(it.desc || "").toLowerCase().includes(q)
      );
    }
    if (this.modal.type === "models") {
      // Keep starred models pinned first inside each group, Google separated from OpenRouter/other
      const favSet = new Set(this.handlers.getConfig().favoriteModels || []);
      const g = [];
      const o = [];
      for (const it of base) {
        if (it.bucket === "google") g.push(it);
        else o.push(it);
      }
      const pinSort = (arr) => arr.sort((a, b) => (favSet.has(b.id) ? 1 : 0) - (favSet.has(a.id) ? 1 : 0));
      return [...pinSort(g), ...pinSort(o)];
    }
    return base;
  }

  async onKey(buf) {
    const s = buf.toString("utf8");

    // 0. Interactive Questions overlay (OpenCode-style)
    if (this.questionState) {
      const qs = this.questionState;
      const n = qs.options.length;
      if (s === "\x1b[A" && n) {
        qs.idx = (qs.idx - 1 + n) % n;
        this.render();
        return;
      }
      if (s === "\x1b[B" && n) {
        qs.idx = (qs.idx + 1) % n;
        this.render();
        return;
      }
      if (/^[1-5]$/.test(s)) {
        const i = Number(s) - 1;
        if (i >= 0 && i < n) {
          const picked = qs.options[i];
          this.questionState = null;
          qs.resolve(picked);
          this.render();
          return;
        }
      }
      if (s === "\r" || s === "\n") {
        const picked = qs.options[qs.idx] || "";
        this.questionState = null;
        qs.resolve(picked);
        this.render();
        return;
      }
      if (s === "\x1b" || s === "\x03") {
        this.questionState = null;
        qs.resolve(null);
        this.render();
        return;
      }
      return;
    }

    // 1. Inline confirmation overlay
    if (this.confirmState) {
      const ch = s.toLowerCase();
      if (ch === "y" || s === "\r" || s === "\n") {
        const cb = this.confirmState.resolve;
        this.confirmState = null;
        cb("yes");
        this.render();
        return;
      }
      if (ch === "a") {
        const cb = this.confirmState.resolve;
        this.confirmState = null;
        cb("all");
        this.render();
        return;
      }
      if (ch === "n" || s === "\x1b" || s === "\x03") {
        const cb = this.confirmState.resolve;
        this.confirmState = null;
        cb("no");
        this.render();
        return;
      }
      return;
    }

    // 2. Ctrl+C
    if (s === "\x03") {
      if (this.modal) {
        if (this.modal.type === "themes" && this.modal.origTheme) {
          this.handlers.setTheme(this.modal.origTheme, false);
        }
        this.modal = null;
        this.render();
        return;
      }
      if (this.paletteOpen) {
        this.paletteOpen = false;
        this.input = "";
        this.cursor = 0;
        this.render();
        return;
      }
      this.stop();
      process.exit(0);
    }

    // 3. Modal input handling
    if (this.modal) {
      this.handleModalKey(s);
      return;
    }

    // 4. Busy: allow double-Esc to abort active request, plus scroll
    if (this.busy) {
      if (s === "\x1b") {
        const now = Date.now();
        if (now - this.lastEscAt <= 1200) {
          this.lastEscAt = 0;
          if (this.handlers.onAbort) this.handlers.onAbort();
          this.flash("To'xtatildi (Esc×2)", 2200);
        } else {
          this.lastEscAt = now;
          this.flash("To'xtatish uchun Esc ni yana bosing", 1200);
        }
        return;
      }
      if (s === "\x1b[A") {
        this.scrollOffset += 2;
        this.render();
      } else if (s === "\x1b[B") {
        this.scrollOffset = Math.max(0, this.scrollOffset - 2);
        this.render();
      }
      return;
    }

    // 5. Global shortcuts
    // Shift+Tab cycles mode (Build / Plan / Ask)
    if (s === "\x1b[Z") {
      this.modeIdx = (this.modeIdx + 1) % MODES.length;
      this.flash(`Mode: ${this.mode.label}`);
      return;
    }
    // Ctrl+P opens command palette
    if (s === "\x10") {
      this.paletteOpen = !this.paletteOpen;
      if (this.paletteOpen && !this.input.startsWith("/")) {
        this.input = "/";
        this.cursor = 1;
      }
      this.paletteIdx = 0;
      this.render();
      return;
    }
    // Ctrl+T cycles reasoning effort (auto -> low -> medium -> high -> off)
    if (s === "\x14") {
      const next = this.handlers.cycleEffort ? this.handlers.cycleEffort() : "auto";
      this.flash(`Effort: ${next}`, 1600);
      return;
    }
    // Ctrl+O expands/collapses thought blocks (+ 1 thought / - Thought)
    if (s === "\x0f") {
      this.thinkExpanded = !this.thinkExpanded;
      this.flash(`Thoughts: ${this.thinkExpanded ? "expanded" : "collapsed"}`, 1600);
      return;
    }
    // Ctrl+R opens prompt history
    if (s === "\x12") {
      this.openHistoryModal();
      return;
    }
    // Ctrl+L clears chat
    if (s === "\x0c") {
      this.handlers.clearChat();
      this.messages = [];
      this.scrollOffset = 0;
      this.render();
      return;
    }

    // 5b. Navigation inside @file autocomplete popup
    if (this.fileMenuOpen && this.getActiveMention() !== null) {
      const flist = this.getFilteredFiles();
      if (s === "\x1b[A" && flist.length) {
        this.fileMenuIdx = (this.fileMenuIdx - 1 + flist.length) % flist.length;
        this.render();
        return;
      }
      if (s === "\x1b[B" && flist.length) {
        this.fileMenuIdx = (this.fileMenuIdx + 1) % flist.length;
        this.render();
        return;
      }
      if ((s === "\t" || s === "\r" || s === "\n") && flist.length) {
        const picked = flist[Math.min(this.fileMenuIdx, flist.length - 1)];
        this.input = this.input.replace(/@([A-Za-z0-9._/\-]*)$/, `@${picked} `);
        this.cursor = this.input.length;
        this.fileMenuOpen = false;
        this.fileMenuIdx = 0;
        this.render();
        return;
      }
      if (s === "\x1b") {
        this.fileMenuOpen = false;
        this.render();
        return;
      }
    }

    // 6. Navigation inside / palette
    if (this.paletteOpen || this.input.startsWith("/")) {
      const list = this.getFilteredCommands();
      if (s === "\x1b[A") {
        if (list.length) this.paletteIdx = (this.paletteIdx - 1 + list.length) % list.length;
        this.render();
        return;
      }
      if (s === "\x1b[B") {
        if (list.length) this.paletteIdx = (this.paletteIdx + 1) % list.length;
        this.render();
        return;
      }
      if (s === "\t" && list.length) {
        const picked = list[Math.min(this.paletteIdx, list.length - 1)];
        this.input = picked.cmd + " ";
        this.cursor = this.input.length;
        this.paletteOpen = false;
        this.render();
        return;
      }
      if (s === "\x1b") {
        this.paletteOpen = false;
        this.input = "";
        this.cursor = 0;
        this.render();
        return;
      }
    } else {
      // Scroll chat history when not in palette
      if (s === "\x1b[A" || s === "\x1b[5~") {
        this.scrollOffset += s === "\x1b[5~" ? 6 : 2;
        this.render();
        return;
      }
      if (s === "\x1b[B" || s === "\x1b[6~") {
        this.scrollOffset = Math.max(0, this.scrollOffset - (s === "\x1b[6~" ? 6 : 2));
        this.render();
        return;
      }
    }

    // 7. Enter -> submit command or prompt
    if (s === "\r" || s === "\n") {
      let text = this.input.trim();
      if (this.paletteOpen || (text.startsWith("/") && !text.includes(" "))) {
        const list = this.getFilteredCommands();
        if (list.length && this.input.startsWith("/")) {
          const picked = list[Math.min(this.paletteIdx, list.length - 1)];
          text = picked.cmd;
        }
      }
      this.input = "";
      this.cursor = 0;
      this.paletteOpen = false;
      this.paletteIdx = 0;
      this.render();
      if (text) {
        await this.dispatchInput(text);
      }
      return;
    }

    // 8. Backspace
    if (s === "\x04" && m.type === "sessions" && list[m.idx]) {
      const target = list[m.idx];
      if (this.handlers.deleteSessionById && this.handlers.deleteSessionById(target.id)) {
        m.items = m.items.filter((x) => x.id !== target.id);
        if (m.idx >= m.items.length) m.idx = Math.max(0, m.items.length - 1);
        this.flash(`O'chirildi: ${truncPlain(target.title || target.id, 20)}`);
      }
      this.render();
      return;
    }
    if (s === "\x7f" || s === "\b") {
      if (this.cursor > 0) {
        this.input = this.input.slice(0, this.cursor - 1) + this.input.slice(this.cursor);
        this.cursor -= 1;
      }
      this.syncInputPopups();
      this.paletteIdx = 0;
      this.fileMenuIdx = 0;
      this.render();
      return;
    }

    // 9. Left/Right cursor
    if (s === "\x1b[D") {
      this.cursor = Math.max(0, this.cursor - 1);
      this.render();
      return;
    }
    if (s === "\x1b[C") {
      this.cursor = Math.min(this.input.length, this.cursor + 1);
      this.render();
      return;
    }

    // 10. Printable characters (including pasted text)
    const clean = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, "");
    if (clean) {
      this.input = this.input.slice(0, this.cursor) + clean + this.input.slice(this.cursor);
      this.cursor += clean.length;
      this.syncInputPopups();
      this.paletteIdx = 0;
      this.fileMenuIdx = 0;
      this.render();
    }
  }

  handleModalKey(s) {
    const m = this.modal;
    if (!m) return;

    if (s === "\x1b") {
      if (m.type === "themes" && m.origTheme) {
        this.handlers.setTheme(m.origTheme, false);
      }
      this.modal = null;
      this.render();
      return;
    }

    if (m.type === "help") {
      if (s === "\r" || s === "\n" || s === "q") {
        this.modal = null;
        this.render();
      }
      return;
    }

    if (m.type === "connect" && (m.step === "baseUrl" || m.step === "apiKey")) {
      if (s === "\r" || s === "\n") {
        const val = m.query.trim();
        if (m.step === "baseUrl") {
          m.draft.baseUrl = val || PROVIDERS[m.draft.provider].baseUrl;
          m.step = "apiKey";
          m.query = "";
          this.render();
          return;
        }
        // Finalize connect
        m.draft.apiKey = val;
        this.handlers.applyConnect(m.draft);
        this.modelCache = null;
        this.modal = null;
        this.flash(`Ulandi: ${m.draft.provider}`);
        return;
      }
      if (s === "\x7f" || s === "\b") {
        m.query = m.query.slice(0, -1);
        this.render();
        return;
      }
      const clean = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, "");
      if (clean) {
        m.query += clean;
        this.render();
      }
      return;
    }

    const list = this.getModalFiltered();

    if (m.type === "models" && s === "*" && list[m.idx]) {
      const added = this.handlers.toggleFavorite ? this.handlers.toggleFavorite(list[m.idx].id) : false;
      this.flash(`${added ? "★" : "☆"} ${list[m.idx].displayName || list[m.idx].id}`, 1600);
      return;
    }

    if (m.type === "models" && (s === "\x1b[D" || s === "\x1b[C" || s === "\t")) {
      const tabs = this.getModelTabs();
      if (tabs.length > 1) {
        const curIdx = Math.max(0, tabs.findIndex((t) => t.id === (m.tab || "all")));
        const step = s === "\x1b[D" ? -1 : 1;
        m.tab = tabs[(curIdx + step + tabs.length) % tabs.length].id;
        m.idx = 0;
        this.render();
      }
      return;
    }

    if (s === "\x1b[A") {
      if (list.length) {
        m.idx = (m.idx - 1 + list.length) % list.length;
        if (m.type === "themes") this.handlers.setTheme(list[m.idx].id, false);
      }
      this.render();
      return;
    }
    if (s === "\x1b[B") {
      if (list.length) {
        m.idx = (m.idx + 1) % list.length;
        if (m.type === "themes") this.handlers.setTheme(list[m.idx].id, false);
      }
      this.render();
      return;
    }
    if (s === "\r" || s === "\n") {
      if (m.type === "models") {
        const chosen = list[m.idx]?.id || m.query.trim();
        if (chosen) {
          this.handlers.setModel(chosen, list[m.idx] || null);
          this.flash(`Model: ${list[m.idx]?.displayName || prettifyModelName(chosen)}`);
        }
        this.modal = null;
        this.render();
        return;
      }
      if (m.type === "themes" && list[m.idx]) {
        this.handlers.setTheme(list[m.idx].id, true);
        this.flash(`Tema: ${list[m.idx].id}`);
        this.modal = null;
        this.render();
        return;
      }
      if (m.type === "connect" && list[m.idx]) {
        const pKey = list[m.idx].id;
        m.draft.provider = pKey;
        m.draft.baseUrl = PROVIDERS[pKey].baseUrl;
        m.query = "";
        if (pKey === "custom") {
          m.step = "baseUrl";
        } else if (pKey === "ollama" || pKey === "lmstudio") {
          this.handlers.applyConnect({ provider: pKey, baseUrl: PROVIDERS[pKey].baseUrl, apiKey: "" });
          this.modelCache = null;
          this.modal = null;
          this.flash(`Ulandi: ${pKey} (local)`);
          return;
        } else {
          m.step = "apiKey";
        }
        this.render();
        return;
      }
      if (m.type === "history" && list[m.idx]) {
        this.input = list[m.idx].title || "";
        this.cursor = this.input.length;
        this.syncInputPopups();
        this.modal = null;
        this.render();
        return;
      }
      if (m.type === "sessions" && list[m.idx]) {
        const picked = list[m.idx];
        this.handlers.loadSessionById(picked.id);
        this.modal = null;
        this.flash(`Ochildi: ${truncPlain(picked.title || picked.id, 24)}`);
        return;
      }
      return;
    }
    if (s === "\x7f" || s === "\b") {
      m.query = m.query.slice(0, -1);
      m.idx = 0;
      this.render();
      return;
    }
    const clean = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, "");
    if (clean) {
      m.query += clean;
      m.idx = 0;
      this.render();
    }
  }

  async dispatchInput(text) {
    if (text === "/exit" || text === "/quit") {
      this.stop();
      process.exit(0);
    }
    if (text === "/models" || text === "/model") {
      this.openModelsModal();
      return;
    }
    if (text === "/themes" || text === "/theme") {
      this.openThemesModal();
      return;
    }
    if (text === "/connect" || text === "/setup") {
      this.openConnectModal();
      return;
    }
    if (text === "/agents" || text === "/agent") {
      this.modeIdx = (this.modeIdx + 1) % MODES.length;
      this.flash(`Mode: ${this.mode.label}`);
      return;
    }
    if (text === "/sessions" || text === "/session") {
      this.openSessionsModal();
      return;
    }
    if (text === "/help") {
      this.openHelpModal();
      return;
    }
    if (text === "/new" || text === "/clear") {
      this.handlers.clearChat();
      this.messages = [];
      this.scrollOffset = 0;
      this.flash("Chat tozalandi");
      return;
    }
    if (text.startsWith("/")) {
      await this.handlers.onSlash(text);
      return;
    }
    await this.handlers.onPrompt(text, this.mode.id);
  }

  buildComposerLines(cols, theme) {
    const cfg = this.handlers.getConfig();
    const boxW = Math.max(30, cols - 2);
    const innerW = boxW - 2;      // strictly between │ and │
    const contentW = innerW - 2;  // 1 left pad + content + 1 right pad
    const modeColor =
      this.mode.id === "plan"
        ? theme.barPlan
        : this.mode.id === "ask"
        ? theme.barAsk
        : theme.barBuild;

    // Context & cost summary
    const maxCtx = Number(cfg.contextLength || guessContextLength(cfg.model));
    const ctxPct = maxCtx > 0 ? Math.min(100, (this.usage.ctxTokens / maxCtx) * 100) : 0;
    const ctxColor = ctxPct >= 80 ? theme.err : ctxPct >= 50 ? theme.primary : theme.ok;
    const ctxLabel = `${formatTokens(this.usage.ctxTokens)}/${formatTokens(maxCtx)}`;
    const costLabel = formatCost(this.usage.costUsd);

    const bCol = this.busy ? theme.primary : modeColor;

    // Row builder: GUARANTEED exact visible width (1 + boxW)
    const boxRow = (content) => {
      const vLen = visLen(content);
      const pad = Math.max(0, contentW - vLen);
      return ` ${bCol}│${RST} ${content}${" ".repeat(pad)} ${bCol}│${RST}`;
    };

    const topLabel = ` ${ctxLabel} (${ctxPct.toFixed(0)}%) `;
    const topFill = Math.max(1, innerW - topLabel.length - 1);
    const topTitle = ` ${this.mode.label} `;
    const usedTop = topTitle.length + topLabel.length;
    let topLine;
    if (innerW >= usedTop + 2) {
      const midFill = innerW - usedTop;
      topLine = ` ${bCol}╭${BOLD}${modeColor}${topTitle}${RST}${bCol}${"─".repeat(midFill)}${ctxColor}${topLabel}${bCol}╮${RST}`;
    } else {
      topLine = ` ${bCol}╭${"─".repeat(Math.max(1, innerW - topLabel.length))}${ctxColor}${topLabel}${bCol}╮${RST}`;
    }

    // Input line: crisp › prompt chevron + visible cursor + dim placeholder
    let inputLine;
    if (!this.input) {
      const phText = cfg.lang === "en" ? "Ask anything... (/ menu)" : "Xabar yozing... (/ menyu)";
      const ph = truncPlain(phText, contentW - 4);
      inputLine = `${BOLD}${modeColor}›${RST} ${modeColor}█${RST}${theme.sub}${ph}${RST}`;
    } else {
      const shown = truncPlain(this.input, contentW - 3);
      inputLine = `${BOLD}${modeColor}›${RST} ${theme.text}${shown}${modeColor}█${RST}`;
    }

    // Meta line: clean readable model name + free/cost pill on the right
    const rawModel = String(cfg.model || "model");
    const isFree = rawModel.endsWith(":free");
    const cleanModel = prettifyModelName(rawModel);
    const effort = String(cfg.effort || "auto").toLowerCase();
    const effMap = {
      high: "\x1b[38;2;245;158;11m",
      medium: theme.primarySoft,
      low: theme.sub,
      off: `${DIM}${theme.sub}`,
      auto: theme.sub,
    };
    const effColor = effMap[effort] || theme.sub;
    const showEff = effort !== "auto";
    const effPlain = showEff ? ` · ${effort}` : "";
    const badgePlain = isFree ? "FREE" : costLabel;
    const badgeColored = isFree ? `${theme.freePill || theme.ok} FREE ${RST}` : `${theme.primary}${costLabel}${RST}`;
    const badgeVis = isFree ? 6 : badgePlain.length;
    const maxModelLen = Math.max(8, contentW - badgeVis - effPlain.length - 2);
    const modelShort = truncPlain(cleanModel, maxModelLen);
    const metaGap = Math.max(1, contentW - modelShort.length - effPlain.length - badgeVis);
    const effColored = showEff ? `${theme.sub} · ${RST}${effColor}${effort}${RST}` : "";
    const metaLine = `${theme.text}${modelShort}${RST}${effColored}${" ".repeat(metaGap)}${badgeColored}`;

    const botLine = ` ${bCol}╰${"─".repeat(innerW)}╯${RST}`;

    const rawCwd = this.handlers.getShortCwd();
    const rightHint = cols >= 48 ? "shift+tab mode · ctrl+p cmds" : "tab mode · ^p cmds";
    const maxCwd = Math.max(6, boxW - 2 - rightHint.length);
    const cwdTrim = truncPlain(rawCwd, maxCwd);
    const hintGap = Math.max(1, boxW - cwdTrim.length - rightHint.length);
    const hintText = this.statusFlash
      ? `${theme.ok}${truncPlain(this.statusFlash, boxW)}${RST}`
      : `${theme.sub}${cwdTrim}${" ".repeat(hintGap)}${rightHint}${RST}`;

    return [topLine, boxRow(inputLine), boxRow(""), boxRow(metaLine), botLine, ` ${hintText}`];
  }

  buildPaletteLines(cols, theme) {
    const list = this.getFilteredCommands();
    const maxRows = 7;
    const w = Math.max(28, cols - 2);
    const out = [];
    if (!list.length) {
      out.push(` ${theme.sub}Mos buyruq topilmadi${RST}`);
      return out;
    }
    const start = Math.max(0, Math.min(this.paletteIdx - Math.floor(maxRows / 2), list.length - maxRows));
    const slice = list.slice(start, start + maxRows);
    slice.forEach((item, i) => {
      const realIdx = start + i;
      const isSel = realIdx === this.paletteIdx;
      const cmdCol = padPlain(item.cmd, 11);
      const descCol = padPlain(item.desc, Math.max(8, w - 14));
      if (isSel) {
        const rb = theme.rowSelBg || theme.surfaceHi;
        out.push(` ${rb}${theme.primary}▎${BOLD}${theme.text}${cmdCol}${RST}${rb}${theme.sub}${descCol} ${RST}`);
      } else {
        out.push(` ${theme.surface}${theme.primary} ${cmdCol}${theme.sub}${descCol} ${RST}`);
      }
    });
    return out;
  }

  buildFileMenuLines(cols, theme) {
    const list = this.getFilteredFiles();
    const w = Math.max(28, cols - 2);
    const out = [];
    if (!list.length) {
      out.push(` ${theme.sub}@ fayl topilmadi${RST}`);
      return out;
    }
    list.forEach((fp, i) => {
      const isSel = i === Math.min(this.fileMenuIdx, list.length - 1);
      const shown = padPlain(`@${truncPlain(fp, w - 5)}`, Math.max(10, w - 3));
      if (isSel) {
        const rb = theme.rowSelBg || theme.surfaceHi;
        out.push(` ${rb}${theme.primary}▎${BOLD}${theme.text} ${shown}${RST} `);
      } else {
        out.push(` ${theme.surface}${theme.accent}  ${shown}${RST} `);
      }
    });
    return out;
  }

  buildChatLines(cols, theme, maxHeight) {
    const boxW = Math.max(28, cols - 2);
    const textW = Math.max(18, boxW - 4);
    const lines = [];

    for (const msg of this.messages) {
      if (msg.role === "user") {
        lines.push("");
        for (const l of wrapWords(msg.text, textW)) {
          const pad = Math.max(0, boxW - 4 - l.length);
          lines.push(` ${theme.surface}${theme.primary}┃${RST}${theme.surface} ${BOLD}${theme.text}${l}${RST}${theme.surface}${" ".repeat(pad)} ${RST}`);
        }
      } else if (msg.role === "thinking") {
        const body = String(msg.text || "").trim();
        if (!body) continue;
        const msStr = msg.ms ? ` · ${msg.ms}ms` : "";
        const expanded = this.thinkExpanded || msg.live;
        const thinkAccent = "\x1b[38;2;245;158;11m";
        if (!expanded) {
          lines.push(`  ${thinkAccent}+ Thought${RST}${theme.sub}${DIM}${msStr}  (ctrl+o)${RST}`);
        } else {
          lines.push(`  ${thinkAccent}- Thought${RST}${theme.sub}${DIM}${msStr}${msg.live ? "..." : ""}${RST}`);
          const wrapped = wrapWords(body, textW - 2);
          const cap = msg.live ? wrapped.slice(-6) : wrapped.slice(0, 10);
          for (const l of cap) {
            lines.push(`  ${theme.border}┊${RST} ${DIM}${theme.sub}${l}${RST}`);
          }
        }
      } else if (msg.role === "code") {
        const title = ` ${truncPlain(msg.title || "code", boxW - 8)} `;
        const fill = Math.max(2, boxW - 3 - title.length);
        lines.push(` ${theme.border}┌─${theme.accent}${title}${theme.border}${"─".repeat(fill)}┐${RST}`);
        const codeLines = String(msg.text || "").split(/\r?\n/).slice(0, 14);
        codeLines.forEach((cl, idx) => {
          const ln = String(idx + 1).padStart(2, " ");
          const shown = truncPlain(cl, Math.max(10, textW - 4));
          const rowText = `${ln}  ${shown}`;
          const pad = Math.max(0, boxW - 4 - rowText.length);
          lines.push(` ${theme.border}│${RST} ${DIM}${theme.sub}${ln}${RST}  ${theme.primarySoft}${shown}${" ".repeat(pad)} ${theme.border}│${RST}`);
        });
        lines.push(` ${theme.border}└${"─".repeat(Math.max(2, boxW - 2))}┘${RST}`);
      } else if (msg.role === "assistant") {
        lines.push("");
        lines.push(...renderMdBlock(msg.text, textW, theme));
        if (msg.meta) {
          lines.push(`  ${DIM}${theme.sub}${truncPlain(msg.meta, textW)}${RST}`);
        }
      } else if (msg.role === "tool") {
        const isErr = msg.ok === false;
        if (isErr) {
          lines.push("");
          const title = " Xato ";
          lines.push(` ${theme.err}┌─${BOLD}${title}${RST}${theme.err}${"─".repeat(Math.max(2, boxW - 3 - title.length))}┐${RST}`);
          for (const l of wrapWords(msg.text, textW)) {
            const pad = Math.max(0, boxW - 4 - l.length);
            lines.push(` ${theme.err}│${RST} ${theme.text}${l}${" ".repeat(pad)} ${theme.err}│${RST}`);
          }
          lines.push(` ${theme.err}└${"─".repeat(Math.max(2, boxW - 2))}┘${RST}`);
        } else {
          const wrapped = wrapWords(msg.text, textW - 2);
          wrapped.forEach((l, idx) => {
            const lead = idx === 0 ? `${theme.ok}◆${RST}` : " ";
            lines.push(`  ${lead} ${theme.sub}${l}${RST}`);
          });
        }
      } else if (msg.role === "diff") {
        lines.push(`  ${theme.border}┌─ ${theme.accent}${truncPlain(msg.title || "diff", textW - 4)}${RST}`);
        for (const dl of msg.text.split("\n").slice(0, 12)) {
          const t = truncPlain(dl, textW - 2);
          if (dl.startsWith("+")) lines.push(`  ${theme.diffAdd} ${t} ${RST}`);
          else if (dl.startsWith("-")) lines.push(`  ${theme.diffDel} ${t} ${RST}`);
          else lines.push(`  ${theme.sub} ${t}${RST}`);
        }
      } else {
        for (const l of wrapWords(msg.text, textW)) {
          lines.push(`  ${theme.sub}${l}${RST}`);
        }
      }
    }
    const maxScroll = Math.max(0, lines.length - maxHeight);
    if (this.scrollOffset > maxScroll) this.scrollOffset = maxScroll;
    const end = lines.length - this.scrollOffset;
    const start = Math.max(0, end - maxHeight);
    return lines.slice(start, end);
  }

  buildModalOverlay(cols, rows, theme) {
    const m = this.modal;
    const mw = Math.max(30, Math.min(cols - 2, 54));
    const inner = mw - 4;
    const box = [];

    const topBorder = `${theme.surface}${theme.border}╭${"─".repeat(mw - 2)}╮${RST}`;
    const botBorder = `${theme.surface}${theme.border}╰${"─".repeat(mw - 2)}╯${RST}`;
    const row = (content) => {
      const pad = Math.max(0, mw - 4 - visLen(content));
      const fixed = String(content).replaceAll(RST, RST + theme.surface);
      return `${theme.surface}${theme.border}│${RST}${theme.surface} ${fixed}${" ".repeat(pad)} ${theme.surface}${theme.border}│${RST}`;
    };

    box.push(topBorder);

    if (m.type === "help") {
      box.push(row(`${BOLD}${theme.primary}Shortcuts & Commands${RST}${" ".repeat(Math.max(1, inner - 23))}${theme.sub}esc${RST}`));
      box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));
      const pairs = [
        ["/", "Live command palette"],
        ["Shift+Tab", "Toggle Build / Plan / Ask"],
        ["Ctrl+P", "Open command palette"],
        ["Ctrl+L", "Clear chat history"],
        ["Ctrl+C", "Cancel modal / exit"],
        ["@file", "Attach project file"],
        ["Ctrl+R", "Search prompt history"],
        ["/compact", "Compress chat context"],
        ["/copy", "Copy reply (/copy code)"],
        ["/models", "Tabs ←→ · * star model"],
        ["/themes", "Live preview 7 themes"],
        ["/connect", "Provider & masked key"],
      ];
      for (const [k, v] of pairs) {
        box.push(row(`${theme.accent}${padPlain(k, 11)}${theme.text}${truncPlain(v, inner - 11)}${RST}`));
      }
      box.push(botBorder);
      return box;
    }

    if (m.type === "connect" && m.step !== "provider") {
      const title = m.step === "baseUrl" ? "Custom Base URL" : `API Key · ${m.draft.provider}`;
      box.push(row(`${BOLD}${theme.primary}${truncPlain(title, inner - 4)}${RST}${" ".repeat(Math.max(1, inner - title.length - 3))}${theme.sub}esc${RST}`));
      box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));
      const shown =
        m.step === "apiKey"
          ? "•".repeat(Math.min(m.query.length, inner - 2)) + `${theme.primary}█${RST}`
          : truncPlain(m.query, inner - 1) + `${theme.primary}█${RST}`;
      box.push(row(shown));
      box.push(row(`${theme.sub}${m.step === "apiKey" ? "Hidden for screenshot safety" : "e.g. https://api.example.com/v1"}${RST}`));
      box.push(row(`${theme.sub}enter save · esc back${RST}`));
      box.push(botBorder);
      return box;
    }

    const titleMap = {
      models: "Models",
      themes: "Select theme",
      connect: "Connect provider",
      sessions: "Saved sessions",
      history: "Prompt history",
    };
    const list = this.getModalFiltered();
    const title = titleMap[m.type] || "Menu";
    if (m.type === "models") {
      const countTag = `${list.length}`;
      const rightTag = "esc";
      const midGap = Math.max(1, inner - title.length - countTag.length - rightTag.length - 3);
      box.push(row(`${BOLD}${theme.primary}◆ ${theme.text}${title}${RST} ${DIM}${theme.sub}${countTag}${RST}${" ".repeat(midGap)}${theme.sub}${rightTag}${RST}`));

      // Sleek provider tabs: All | Google | OpenRouter | Free
      const tabs = this.getModelTabs();
      if (tabs.length > 1) {
        const tabParts = tabs.map((t) => {
          const active = (m.tab || "all") === t.id;
          if (active) return `${String(theme.selBg || theme.surfaceHi).replace("\x1b[38;", "\x1b[48;")}${theme.selFg || theme.text}${BOLD} ${t.label} ${RST}`;
          return `${theme.surfaceHi}${theme.sub} ${t.label} ${RST}`;
        });
        box.push(row(tabParts.join(`${theme.surface} `)));
      }
      const searchStr = m.query
        ? `${theme.accent}⌕${RST} ${theme.text}${truncPlain(m.query, inner - 4)}${theme.primary}█${RST}`
        : `${theme.sub}⌕ Filter name or provider…${RST}`;
      box.push(row(searchStr));
      box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));

      const otherLabel = m.provider === "openrouter" ? "OpenRouter" : (PROVIDERS[m.provider]?.label || m.provider || "Other");
      const maxRows = Math.max(5, Math.min(11, rows - 12));
      if (!list.length) {
        box.push(row(`${theme.sub}${m.query ? `Enter → custom: ${truncPlain(m.query, inner - 16)}` : "Hech narsa topilmadi"}${RST}`));
      } else {
        // Build visual rows including clean group headers when showing both Google and OpenRouter/other
        const showHeaders = (m.tab || "all") === "all" && list.some((x) => x.bucket === "google") && list.some((x) => x.bucket !== "google");
        const vRows = [];
        let lastBucket = null;
        const gCount = list.filter((x) => x.bucket === "google").length;
        const oCount = list.length - gCount;
        list.forEach((it, idx) => {
          if (showHeaders && it.bucket !== lastBucket) {
            lastBucket = it.bucket;
            const isG = it.bucket === "google";
            vRows.push({
              kind: "header",
              label: isG ? `Google · ${gCount}` : `${otherLabel} · ${oCount}`,
              color: isG ? (theme.vendorGoogle || theme.accent) : (theme.vendorOpenRouter || theme.primarySoft),
            });
          }
          vRows.push({ kind: "item", it, idx });
        });

        const selVIdx = Math.max(0, vRows.findIndex((r) => r.kind === "item" && r.idx === m.idx));
        let start = Math.max(0, Math.min(selVIdx - Math.floor(maxRows / 2), vRows.length - maxRows));
        if (start > 0 && vRows[start]?.kind === "item" && vRows[start - 1]?.kind === "header" && selVIdx >= start) {
          start -= 1;
        }
        vRows.slice(start, start + maxRows).forEach((vr) => {
          if (vr.kind === "header") {
            const hText = ` ${vr.label} `;
            const lineLen = Math.max(2, inner - hText.length);
            box.push(row(`${BOLD}${vr.color}──${hText}${theme.border}${"─".repeat(Math.max(0, lineLen - 2))}${RST}`));
            return;
          }
          const it = vr.it;
          const isSel = vr.idx === m.idx;
          const isFav = (this.handlers.getConfig().favoriteModels || []).includes(it.id);
          const display = `${isFav ? "★ " : ""}${it.displayName || prettifyModelName(it.id)}`;
          const ctxShort = it.contextLength ? formatTokens(it.contextLength).padStart(4, " ") : "    ";
          const freeVis = 6; // fixed column for crisp alignment
          const rightVis = 5 + freeVis; // "128K " + " FREE "
          const nameMax = Math.max(8, inner - rightVis - 3);
          const nameStr = padPlain(truncPlain(display, nameMax), nameMax);
          const ctxCol = `${DIM}${theme.sub}${ctxShort}${RST} `;
          const freeCol = it.free ? `${theme.freePill || theme.ok} FREE ${RST}` : "      ";
          if (isSel) {
            const rb = theme.rowSelBg || theme.surfaceHi;
            const ctxSel = ctxShort ? `${rb}${theme.sub}${ctxShort}${RST}${rb} ` : "";
            const gap = Math.max(0, inner - 2 - nameMax - rightVis);
            box.push(
              `${theme.surface}${theme.border}│${RST}${theme.surface} ${rb}${theme.primary}▎${RST}${rb} ${BOLD}${theme.text}${nameStr}${RST}${rb}${" ".repeat(gap)}${ctxSel}${freeCol}${RST}${theme.surface} ${theme.border}│${RST}`
            );
          } else {
            const gap = Math.max(0, inner - 2 - nameMax - rightVis);
            box.push(row(`  ${theme.text}${nameStr}${" ".repeat(gap)}${ctxCol}${freeCol}${RST}`));
          }
        });
      }

      // Inspector bar showing exact raw model slug + vendor so names are pretty AND unambiguous
      const cur = list[m.idx];
      if (cur) {
        const vTag = cur.bucket === "google" ? "Google" : (cur.vendorLabel || otherLabel || "");
        const slugMax = Math.max(10, inner - vTag.length - 3);
        const rawSlug = truncPlain(cur.id, slugMax);
        const inspGap = Math.max(1, inner - rawSlug.length - vTag.length);
        box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));
        box.push(row(`${DIM}${theme.sub}${rawSlug}${RST}${" ".repeat(inspGap)}${cur.bucket === "google" ? (theme.vendorGoogle || theme.accent) : (theme.vendorOpenRouter || theme.primarySoft)}${vTag}${RST}`));
      }
      box.push(row(`${theme.sub}${truncPlain("←→/tab tab · * star · enter select", inner)}${RST}`));
      box.push(botBorder);
      return box;
    }

    const escGap = Math.max(1, inner - title.length - 3);
    box.push(row(`${BOLD}${theme.text}${title}${RST}${" ".repeat(escGap)}${theme.sub}esc${RST}`));
    const searchStr = m.query ? `${theme.text}${truncPlain(m.query, inner - 2)}${theme.primary}█${RST}` : `${theme.sub}⌕ type to filter…${RST}`;
    box.push(row(searchStr));
    box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));

    const maxItems = Math.max(4, Math.min(9, rows - 10));
    if (!list.length) {
      box.push(row(`${theme.sub}Hech narsa topilmadi${RST}`));
    } else {
      const start = Math.max(0, Math.min(m.idx - Math.floor(maxItems / 2), list.length - maxItems));
      list.slice(start, start + maxItems).forEach((it, i) => {
        const isSel = start + i === m.idx;
        let label = "";
        if (m.type === "themes") {
          const tObj = THEMES[it.id];
          const sw = `${tObj.primary}██${tObj.accent}██${RST}`;
          const txt = padPlain(truncPlain(`${it.id}  ${it.desc}`, inner - 8), inner - 8);
          if (isSel) {
            const rb = theme.rowSelBg || theme.surfaceHi;
            box.push(`${theme.surface}${theme.border}│${RST} ${rb}${theme.primary}▎${RST}${rb} ${sw} ${BOLD}${theme.text}${txt}${RST} ${theme.border}│${RST}`);
          } else {
            box.push(row(`  ${sw} ${theme.text}${txt}${RST}`));
          }
          return;
        } else if (m.type === "connect") {
          const hasKey = Boolean((this.handlers.getConfig().apiKeys || {})[it.id]);
          const mark = hasKey ? "● " : "  ";
          label = padPlain(`${mark}${it.label || it.id} · ${it.note}`, inner - 2);
        } else if (m.type === "history") {
          label = padPlain(truncPlain(it.title || "", inner - 2), inner - 2);
        } else if (m.type === "sessions") {
          const meta = `${it.count || 0}msg`;
          const maxTitle = Math.max(8, inner - meta.length - 3);
          const t = truncPlain(it.title || it.id, maxTitle);
          label = padPlain(t, maxTitle) + " " + meta;
        } else {
          label = padPlain(it.id, inner - 2);
        }

        if (isSel) {
          const rb = theme.rowSelBg || theme.surfaceHi;
          box.push(`${theme.surface}${theme.border}│${RST} ${rb}${theme.primary}▎${RST}${rb} ${BOLD}${theme.text}${padPlain(label, inner - 2)}${RST} ${theme.border}│${RST}`);
        } else {
          box.push(row(`  ${theme.text}${label}${RST}`));
        }
      });
    }

    const foot =
      m.type === "models"
        ? `${m.status || ""} · ↑↓ move · enter select`
        : m.type === "connect"
        ? `Key saved masked · ${maskApiKey(this.handlers.getConfig().apiKey)}`
        : m.type === "sessions"
        ? "↑↓ move · enter open · ctrl+d del"
        : "↑↓ move · enter select · esc close";
    box.push(row(`${theme.border}${"─".repeat(inner)}${RST}`));
    box.push(row(`${theme.sub}${truncPlain(foot, inner)}${RST}`));
    box.push(botBorder);
    return box;
  }

  render() {
    if (!this.active) return;
    const cols = Math.max(36, (process.stdout.columns || 44) - 1);
    const rows = Math.max(16, process.stdout.rows || 28);
    const theme = this.theme;
    const cfg = this.handlers.getConfig();

    const frame = [];
    const dots = ["▖", "▘", "▝", "▗", "▖", "▘", "▝", "▗"];
    const footerLeft = this.busy
      ? `${theme.primary}${dots[this.busyFrame]} ${truncPlain(this.busyLabel, Math.max(8, cols - 26))}${RST}${theme.sub} · esc×2${RST}`
      : `${theme.ok}⊙${RST} ${theme.sub}${this.handlers.getMcpCount()} MCP${RST}`;
    const footerRight = `${theme.sub}${cfg.provider} · ${theme.primary}${theme.name}${RST}`;
    const footerGap = Math.max(1, cols - 2 - visLen(footerLeft) - visLen(footerRight));
    const footer = ` ${footerLeft}${" ".repeat(footerGap)}${footerRight}`;

    const composer = this.buildComposerLines(cols, theme);
    const palette = this.paletteOpen || (this.input.startsWith("/") && !this.input.includes(" "))
      ? this.buildPaletteLines(cols, theme)
      : (this.fileMenuOpen && this.getActiveMention() !== null ? this.buildFileMenuLines(cols, theme) : []);

    const confirmRows = this.confirmState
      ? [
          ` ${theme.surfaceHi}${theme.primary} ! ${BOLD}${truncPlain(this.confirmState.label, cols - 6)} ${RST}`,
          ` ${theme.surface}${theme.sub}   ${truncPlain(this.confirmState.detail || "", cols - 6)} ${RST}`,
          ` ${theme.surface}${theme.ok} [y] ruxsat  ${theme.err}[n] rad  ${theme.accent}[a] hammasi ${RST}`,
        ]
      : [];
    if (this.questionState) {
      const qs = this.questionState;
      const qw = Math.max(30, cols - 2);
      const qi = qw - 4;
      confirmRows.push(` ${theme.primary}┌─${BOLD} Questions ${RST}${theme.primary}${"─".repeat(Math.max(1, qw - 14))}┐${RST}`);
      for (const l of wrapWords(qs.question, qi)) {
        const pad = Math.max(0, qi - l.length);
        confirmRows.push(` ${theme.primary}│${RST} ${BOLD}${theme.text}${l}${" ".repeat(pad)} ${theme.primary}│${RST}`);
      }
      qs.options.forEach((opt, i) => {
        const isSel = i === qs.idx;
        const label = truncPlain(`${i + 1}. ${opt}`, qi);
        const pad = Math.max(0, qi - label.length);
        if (isSel) {
          confirmRows.push(` ${theme.primary}│${RST} ${theme.selBg}${theme.selFg}${BOLD}${label}${" ".repeat(pad)}${RST} ${theme.primary}│${RST}`);
        } else {
          confirmRows.push(` ${theme.primary}│${RST} ${theme.text}${label}${" ".repeat(pad)} ${theme.primary}│${RST}`);
        }
      });
      const foot = truncPlain("↑↓ select · enter submit · esc dismiss", qi);
      confirmRows.push(` ${theme.primary}│${RST} ${theme.sub}${foot}${" ".repeat(Math.max(0, qi - foot.length))} ${theme.primary}│${RST}`);
      confirmRows.push(` ${theme.primary}└${"─".repeat(qw - 2)}┘${RST}`);
    }

    const bottomReserve = composer.length + palette.length + confirmRows.length + 1;
    const mainHeight = Math.max(4, rows - bottomReserve);

    if (this.messages.length === 0) {
      // OpenCode-style centered empty home screen
      const wm = buildBigWordmark(theme, cols);
      const topPad = Math.max(1, Math.floor((mainHeight - wm.length - 1) / 2));
      for (let i = 0; i < topPad; i++) frame.push("");
      frame.push(...wm);
      while (frame.length < mainHeight) frame.push("");
    } else {
      const hdrLeft = `${theme.sub}RE${BOLD}${theme.primary}CODE${RST}`;
      const maxCtx = Number(cfg.contextLength || guessContextLength(cfg.model));
      const pct = maxCtx > 0 ? Math.min(100, (this.usage.ctxTokens / maxCtx) * 100) : 0;
      const cColor = pct >= 80 ? theme.err : pct >= 50 ? theme.primary : theme.ok;
      const costStr = formatCost(this.usage.costUsd);
      const hdrRight = `${cColor}${formatTokens(this.usage.ctxTokens)}/${formatTokens(maxCtx)}${theme.sub} · ${theme.primary}${costStr}${RST}`;
      const hdrGap = Math.max(1, cols - 2 - visLen(hdrLeft) - visLen(hdrRight));
      const header = ` ${hdrLeft}${" ".repeat(hdrGap)}${hdrRight}`;
      const hdrRule = ` ${theme.border}${"─".repeat(Math.max(4, cols - 2))}${RST}`;
      const chatH = Math.max(2, mainHeight - 2);
      const chat = this.buildChatLines(cols, theme, chatH);
      while (chat.length < chatH) chat.push("");
      frame.push(header, hdrRule, ...chat);
    }

    frame.push(...confirmRows);
    frame.push(...palette);
    frame.push(...composer);
    frame.push(footer);

    // Overlay modal centered vertically/horizontally if open
    if (this.modal) {
      const box = this.buildModalOverlay(cols, rows, theme);
      const startRow = Math.max(1, Math.floor((rows - box.length) / 2));
      const boxW = visLen(box[0]);
      const leftPad = Math.max(0, Math.floor((cols - boxW) / 2));
      box.forEach((bLine, i) => {
        if (startRow + i < rows - 1) {
          frame[startRow + i] = " ".repeat(leftPad) + bLine;
        }
      });
    }

    // Repaint entire alternate screen cleanly in one write (zero flicker)
    const out = "\x1b[?2026h\x1b[H" + frame.slice(0, rows).map((l) => l + "\x1b[K").join("\n") + "\x1b[J\x1b[?2026l";
    process.stdout.write(out);
  }
}
