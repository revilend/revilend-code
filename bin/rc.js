#!/usr/bin/env node
// revilend-code (rc) v0.5.1 - OpenCode-style full-screen TUI AI coding agent for Termux & Desktop.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";

import { getTheme, THEMES, BOLD, DIM } from "../src/themes.js";
import { buildTree, grepProject, fetchUrlText, loadImageDataUrl, loadTodos, saveTodos, createSnapshot, listSnapshots, restoreSnapshot, readFileSlice } from "../src/extras.js";
import { PROVIDERS, resolveApiKey, maskApiKey, guessContextLength, prettifyModelName, probeOllama, callChatCompletion, streamChatCompletion } from "../src/providers.js";
import {
  card,
  formatDiffLines,
  notifyDone,
  paint,
  renderBanner,
  renderThemeGallery,
  startSpinner,
} from "../src/ui.js";
import { copyToClipboard, executeTool, generateAgentsMd, getGitBranch, isAllowedPlanFile, listProjectFiles, safeResolve, startLiveServer, TOOL_SCHEMAS } from "../src/tools.js";
import { McpManager } from "../src/mcp.js";
import { repairToolName, parseAndRepairArgs, isContextOverflowError, estimateContextBreakdown, pruneOldToolOutputs, compactMessagesSafe } from "../src/repair.js";
import { EXECUTE_SCHEMA, SUBAGENT_SCHEMA, buildCompactMcpCatalog, runCodeMode, runSubagent } from "../src/codemode.js";
import { FullScreenTUI, formatCost, formatTokens } from "../src/tui.js";

const VERSION = "0.19.3";

const ASK_QUESTION_SCHEMA = {
  type: "function",
  function: {
    name: "ask_question",
    description: "Ask the user a short multiple-choice question (2-5 options) before coding when the request is ambiguous.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "Short clear question." },
        options: { type: "array", items: { type: "string" }, description: "2 to 5 concise choices." },
      },
      required: ["question", "options"],
    },
  },
};

const CONFIG_DIR = path.join(os.homedir(), ".config", "revilend-code");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");
const SESSIONS_DIR = path.join(CONFIG_DIR, "sessions");
const HISTORY_PATH = path.join(CONFIG_DIR, "history.json");

function loadHistory() {
  try {
    if (fs.existsSync(HISTORY_PATH)) {
      const arr = JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8"));
      return Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x.trim()).slice(0, 50) : [];
    }
  } catch {}
  return [];
}

function pushHistory(text) {
  const clean = String(text || "").trim();
  if (!clean) return;
  try {
    const cur = loadHistory().filter((x) => x !== clean);
    cur.unshift(clean);
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(cur.slice(0, 50), null, 2), "utf8");
  } catch {}
}

function expandFileMentions(root, text) {
  const matches = [...String(text || "").matchAll(/@([A-Za-z0-9._/\-]+)/g)];
  if (!matches.length) return { content: text, attached: [] };
  const seen = new Set();
  const blocks = [];
  const attached = [];
  for (const m of matches) {
    const rel = m[1];
    if (seen.has(rel) || attached.length >= 3) continue;
    seen.add(rel);
    try {
      const target = safeResolve(root, rel);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        const body = fs.readFileSync(target, "utf8").slice(0, 4000);
        blocks.push(`\n\n--- @${rel} ---\n${body}`);
        attached.push(rel);
      }
    } catch {}
  }
  return { content: blocks.length ? text + blocks.join("") : text, attached };
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      const provider = parsed.provider || "openrouter";
      const apiKeys = parsed.apiKeys && typeof parsed.apiKeys === "object" ? { ...parsed.apiKeys } : {};
      if (parsed.apiKey && !apiKeys[provider]) apiKeys[provider] = parsed.apiKey;
      const favs = Array.isArray(parsed.favoriteModels) ? parsed.favoriteModels.filter((x) => typeof x === "string") : [];
      return {
        provider,
        baseUrl: parsed.baseUrl || PROVIDERS[provider]?.baseUrl || PROVIDERS.openrouter.baseUrl,
        model: parsed.model || PROVIDERS[provider]?.defaultModel || PROVIDERS.openrouter.defaultModel,
        apiKey: apiKeys[provider] || parsed.apiKey || "",
        apiKeys,
        favoriteModels: favs,
        lang: parsed.lang === "en" ? "en" : "uz",
        theme: parsed.theme && THEMES[parsed.theme] ? parsed.theme : "midnight",
        confirmTools: parsed.confirmTools === true,
      };
    }
  } catch {}
  return {
    provider: "openrouter",
    baseUrl: PROVIDERS.openrouter.baseUrl,
    model: PROVIDERS.openrouter.defaultModel,
    apiKey: "",
    apiKeys: {},
    favoriteModels: [],
    lang: "uz",
    theme: "midnight",
    confirmTools: false,
  };
}

function saveConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
}

function parseArgs(argv) {
  const opts = { prompt: "", plan: false, yes: false, ask: false, setup: false, demoUi: false, theme: "", version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-p" || a === "--prompt") opts.prompt = argv[++i] || "";
    else if (a === "--plan") opts.plan = true;
    else if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--ask" || a === "--confirm") opts.ask = true;
    else if (a === "--setup") opts.setup = true;
    else if (a === "--demo-ui") opts.demoUi = true;
    else if (a === "--theme") opts.theme = argv[++i] || "";
    else if (a === "-v" || a === "--version") opts.version = true;
  }
  return opts;
}

let customSysRole = "";
const pinnedFiles = new Set();

function buildSystemPrompt(root, mode, lang = "uz") {
  const modeText =
    mode === "plan"
      ? "MODE: PLAN (read-only). Inspect files and propose a concise plan. You may write Markdown plan files only inside .recode/plans/ or .opencode/plans/. Do NOT edit project files or run bash."
      : mode === "ask"
      ? "MODE: ASK (direct chat). Answer concisely without calling tools."
      : "MODE: BUILD. Work thoroughly and iteratively: (1) inspect relevant files/state first, (2) plan cleanly, (3) implement complete production-grade changes without stubs or shortcuts, (4) run real verification/QA/tests after writing, and (5) fix every real error or warning found before stopping. Do not settle for a broken or incomplete first draft.";
  const parts = [
    `You are revilend-code v${VERSION}, a concise, practical AI coding agent running inside ${root}.`,
    modeText,
    lang === "en" ? "Reply concisely in English unless the user writes in another language." : "The user speaks Uzbek (O'zbekcha) by default. Always reply in natural Uzbek unless the user clearly writes in another language. If the user writes \"salom\", reply in Uzbek (never Spanish).",
  ];
  for (const rel of ["RECODE.md", "AGENTS.md", path.join(".revilend", "memory.md")]) {
    const fp = path.join(root, rel);
    if (fs.existsSync(fp)) {
      parts.push(`\n${rel}:\n${fs.readFileSync(fp, "utf8").slice(0, 3500)}`);
    }
  }
  if (customSysRole) {
    parts.push(`\nCustom Session Role:\n${customSysRole}`);
  }
  for (const rel of pinnedFiles) {
    try {
      const fp = path.resolve(root, rel);
      if (fs.existsSync(fp)) {
        parts.push(`\n[PINNED FILE: ${rel}]\n${fs.readFileSync(fp, "utf8").slice(0, 3000)}`);
      }
    } catch {}
  }
  return parts.join("\n");
}

function countMcpServers(root) {
  for (const fp of [path.join(root, ".mcp.json"), path.join(root, "mcp.json"), path.join(CONFIG_DIR, "mcp.json")]) {
    if (fs.existsSync(fp)) {
      try {
        const j = JSON.parse(fs.readFileSync(fp, "utf8"));
        const servers = j.mcpServers || j.servers || {};
        return Object.keys(servers).length;
      } catch {}
    }
  }
  return 0;
}

function deriveSessionTitle(messages, fallback = "Yangi chat") {
  const firstUser = (messages || []).find((m) => m.role === "user" && typeof m.content === "string" && m.content.trim());
  if (!firstUser) return fallback;
  const clean = firstUser.content.replace(/\s+/g, " ").trim();
  return clean.length > 36 ? clean.slice(0, 35) + "…" : clean;
}

function makeSessionId() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function saveSession(messages, cfg, root, opts = {}) {
  const hasUser = (messages || []).some((m) => m.role === "user");
  if (!hasUser && !opts.force) return null;
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const id = opts.id || makeSessionId();
  const title = (opts.title && String(opts.title).trim()) || deriveSessionTitle(messages);
  const updatedAt = new Date().toISOString();
  const fp = path.join(SESSIONS_DIR, `${id}.json`);
  const payload = {
    id,
    title,
    updatedAt,
    root,
    model: cfg.model,
    messages,
    uiMessages: Array.isArray(opts.uiMessages) ? opts.uiMessages.slice(-200) : undefined,
    usage: opts.usage || undefined,
  };
  fs.writeFileSync(fp, JSON.stringify(payload, null, 2), "utf8");
  return id;
}

function listSessions() {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  const items = [];
  for (const f of fs.readdirSync(SESSIONS_DIR)) {
    if (!f.endsWith(".json")) continue;
    const id = f.replace(/\.json$/, "");
    const fp = path.join(SESSIONS_DIR, f);
    try {
      const data = JSON.parse(fs.readFileSync(fp, "utf8"));
      const stat = fs.statSync(fp);
      const count = Array.isArray(data.messages) ? data.messages.filter((m) => m.role === "user").length : 0;
      items.push({
        id: data.id || id,
        title: data.title || deriveSessionTitle(data.messages, id),
        updatedAt: data.updatedAt || stat.mtime.toISOString(),
        model: data.model || "",
        count,
      });
    } catch {
      items.push({ id, title: id, updatedAt: "", model: "", count: 0 });
    }
  }
  return items.sort((a, b) => String(b.updatedAt || b.id).localeCompare(String(a.updatedAt || a.id))).slice(0, 30);
}

function readSession(id) {
  try {
    const safeId = path.basename(String(id || ""));
    const fp = path.join(SESSIONS_DIR, `${safeId}.json`);
    if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {}
  return null;
}

function deleteSession(id) {
  try {
    const safeId = path.basename(String(id || ""));
    const fp = path.join(SESSIONS_DIR, `${safeId}.json`);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
      return true;
    }
  } catch {}
  return false;
}

function shortCwd(dir) {
  const home = os.homedir();
  if (dir === home) return "~";
  if (dir.startsWith(home + path.sep)) return "~" + dir.slice(home.length);
  return dir;
}

function runDemoUi(cfg, root) {
  const theme = getTheme(cfg.theme);
  const branch = getGitBranch(root);
  renderBanner(cfg, path.basename(root), branch, false, theme, VERSION);
  renderThemeGallery(theme.name);
  const diffLines = formatDiffLines(
    "const speed = 1;\nconsole.log(speed);",
    "const speed = 42;\nconsole.log(`ok ${speed}`);",
    theme
  );
  card("edit_file · demo.js", diffLines, theme, theme.accent);
  console.log(`  ${paint("◆", theme.primary)} ${paint("Demo rejim: to'liq OpenCode TUI uchun shunchaki", theme.sub)} ${paint("rc", BOLD + theme.text)} ${paint("yozing.", theme.sub)}\n`);
}

async function runHeadlessPrompt(cfg, root, prompt, opts) {
  const theme = getTheme(cfg.theme);
  const mode = opts.plan ? "plan" : "build";
  const messages = [
    { role: "system", content: buildSystemPrompt(root, mode) },
    { role: "user", content: prompt },
  ];
  const spinner = startSpinner("Javob olinmoqda...", theme);
  try {
    const headlessMaxSteps = Math.max(1, Math.min(250, Number(process.env.RECODE_MAX_STEPS || cfg.maxSteps) || 60));
    for (let step = 0; step < headlessMaxSteps; step++) {
      const data = await callChatCompletion(cfg, messages, TOOL_SCHEMAS, { disableTools: mode === "ask" });
      const msg = data.choices?.[0]?.message || {};
      const calls = msg.tool_calls || [];
      messages.push({ role: "assistant", content: msg.content || "", ...(calls.length ? { tool_calls: calls } : {}) });
      if (!calls.length) {
        spinner.stop();
        console.log(msg.content || "");
        notifyDone("revilend-code", "Tayyor");
        return;
      }
      for (const tc of calls) {
        const res = await executeTool(tc.function.name, tc.function.arguments || "{}", {
          root,
          planMode: mode === "plan",
          autoYes: opts.yes ? true : !(opts.ask || cfg.confirmTools === true),
          theme,
          askConfirm: async () => false,
        });
        messages.push({ role: "tool", tool_call_id: tc.id, content: String(res).slice(0, 16000) });
      }
    }
    spinner.stop();
  } catch (e) {
    spinner.stop();
    console.error(paint(`✗ ${e.message}`, theme.err));
    process.exitCode = 1;
  }
}

async function startInteractiveTui(cfg, root, opts) {
  let activeRoot = root;
  let apiMessages = [{ role: "system", content: buildSystemPrompt(activeRoot, opts.plan ? "plan" : "build", cfg.lang) }];
  let autoYes = opts.yes ? true : !(opts.ask || cfg.confirmTools === true);
  let liveServer = null;
  let showThinking = true;
  let msgSeq = 0;
  let activeAbort = null;
  const mcp = new McpManager();
  let mcpSummary = { total: 0, online: 0, toolCount: 0, servers: [] };
  const cleanupMcp = () => mcp.closeAll();
  process.once("exit", cleanupMcp);
  let sessionUsage = { inTokens: 0, outTokens: 0, ctxTokens: 0, costUsd: 0, requests: 0 };
  let currentSessionId = null;
  let currentSessionTitle = null;
  let undoStack = [];
  let redoStack = [];
  const autoSave = () => {
    const savedId = saveSession(apiMessages, cfg, activeRoot, {
      id: currentSessionId || makeSessionId(),
      title: currentSessionTitle,
      uiMessages: tui.messages,
      usage: sessionUsage,
    });
    if (savedId) currentSessionId = savedId;
    return savedId;
  };

  let loadSessionRef = null;
  let submitPromptRef = null;
  const tui = new FullScreenTUI({
    getConfig: () => cfg,
    getShortCwd: () => shortCwd(activeRoot),
    getMcpCount: () => mcpSummary.online || countMcpServers(activeRoot),
    getProjectFiles: () => listProjectFiles(activeRoot, 250),
    listHistory: loadHistory,
    toggleFavorite: (modelId) => {
      if (!Array.isArray(cfg.favoriteModels)) cfg.favoriteModels = [];
      const i = cfg.favoriteModels.indexOf(modelId);
      let added = false;
      if (i >= 0) cfg.favoriteModels.splice(i, 1);
      else {
        cfg.favoriteModels.unshift(modelId);
        cfg.favoriteModels = cfg.favoriteModels.slice(0, 20);
        added = true;
      }
      saveConfig(cfg);
      return added;
    },
    listSessions,
    deleteSessionById: (id) => {
      const ok = deleteSession(id);
      if (ok && currentSessionId === id) {
        currentSessionId = null;
        currentSessionTitle = null;
      }
      return ok;
    },
    onAbort: () => {
      if (activeAbort) activeAbort.abort();
    },
    cycleEffort: () => {
        const order = ["auto", "low", "medium", "high", "off"];
        const cur = String(cfg.effort || "auto").toLowerCase();
        const next = order[(order.indexOf(cur) + 1) % order.length];
        cfg.effort = next;
        saveConfig(cfg);
        return next;
      },
      clearChat: () => {
      autoSave();
      currentSessionId = null;
      currentSessionTitle = null;
      undoStack = [];
      redoStack = [];
      apiMessages = [{ role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) }];
      sessionUsage = { inTokens: 0, outTokens: 0, ctxTokens: 0, costUsd: 0, requests: 0 };
      tui.setUsage(sessionUsage);
    },
    setModel: (modelId, meta) => {
      cfg.model = modelId;
      cfg.contextLength = meta?.contextLength || guessContextLength(modelId);
      cfg.promptPrice = Number(meta?.promptPrice || 0) || 0;
      cfg.completionPrice = Number(meta?.completionPrice || 0) || 0;
      saveConfig(cfg);
    },
    setTheme: (themeName, persist) => {
      if (THEMES[themeName]) {
        cfg.theme = themeName;
        if (persist) saveConfig(cfg);
      }
    },
    applyConnect: (draft) => {
      if (!cfg.apiKeys || typeof cfg.apiKeys !== "object") cfg.apiKeys = {};
      cfg.provider = draft.provider;
      cfg.baseUrl = draft.baseUrl || PROVIDERS[draft.provider]?.baseUrl || "";
      if (draft.apiKey) {
        cfg.apiKeys[draft.provider] = draft.apiKey;
        cfg.apiKey = draft.apiKey;
      } else if (draft.provider === "ollama" || draft.provider === "lmstudio") {
        cfg.apiKeys[draft.provider] = "";
        cfg.apiKey = "";
      } else {
        cfg.apiKey = cfg.apiKeys[draft.provider] || "";
      }
      if (!cfg.model || !PROVIDERS[draft.provider]?.curated?.includes(cfg.model)) {
        cfg.model = PROVIDERS[draft.provider]?.defaultModel || cfg.model;
      }
      saveConfig(cfg);
    },
    loadSessionById: (loadSessionRef = (id) => {
      autoSave();
      const data = readSession(id);
      if (!data) return;
      currentSessionId = data.id || id;
      currentSessionTitle = data.title || null;
      apiMessages = Array.isArray(data.messages) ? data.messages : apiMessages;
      if (data.usage && typeof data.usage === "object") {
        sessionUsage = {
          inTokens: Number(data.usage.inTokens || 0),
          outTokens: Number(data.usage.outTokens || 0),
          ctxTokens: Number(data.usage.ctxTokens || 0),
          costUsd: Number(data.usage.costUsd || 0),
          requests: Number(data.usage.requests || 0),
        };
      } else {
        sessionUsage = { inTokens: 0, outTokens: 0, ctxTokens: 0, costUsd: 0, requests: 0 };
      }
      undoStack = [];
      redoStack = [];
      tui.setUsage(sessionUsage);
      tui.scrollOffset = 0;
      tui.messages = [];
      if (Array.isArray(data.uiMessages) && data.uiMessages.length) {
        tui.messages = data.uiMessages.slice();
        tui.render();
      } else {
        for (const m of apiMessages) {
          if (m.role === "user") tui.addMessage({ role: "user", text: m.content });
          else if (m.role === "assistant" && m.content) tui.addMessage({ role: "assistant", text: m.content });
        }
      }
    }),
    onSlash: async (cmdLine) => {
      const [cmd, ...rest] = cmdLine.trim().split(/\s+/);
      const arg = rest.join(" ").trim();
      if (cmd === "/init") {
        const agentsPath = path.join(activeRoot, "AGENTS.md");
        const force = arg.toLowerCase() === "force" || arg === "--force";
        if (fs.existsSync(agentsPath) && !force) {
          tui.addMessage({
            role: "system",
            text: "AGENTS.md allaqachon bor. Qayta yozish uchun: /init force",
          });
          return;
        }
        const md = generateAgentsMd(activeRoot);
        fs.writeFileSync(agentsPath, md, "utf8");
        apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
        tui.addMessage({ role: "code", title: "AGENTS.md", text: md.trim() });
        tui.flash("AGENTS.md yaratildi va yuklandi");
        return;
      }
      if (cmd === "/undo") {
        const snap = undoStack.pop();
        if (!snap) {
          tui.flash("Qaytaradigan oxirgi qadam yo'q");
          return;
        }
        const forwardFiles = [];
        for (let i = snap.fileChanges.length - 1; i >= 0; i--) {
          const fc = snap.fileChanges[i];
          const curExisted = fs.existsSync(fc.target);
          const curContent = curExisted ? fs.readFileSync(fc.target, "utf8") : "";
          forwardFiles.push({ target: fc.target, relPath: fc.relPath, existed: curExisted, content: curContent });
          if (fc.existed) {
            fs.mkdirSync(path.dirname(fc.target), { recursive: true });
            fs.writeFileSync(fc.target, fc.prevContent, "utf8");
          } else if (fs.existsSync(fc.target)) {
            fs.unlinkSync(fc.target);
          }
        }
        const removedApi = apiMessages.slice(snap.apiLen);
        const removedUi = tui.messages.slice(snap.uiLen);
        apiMessages = apiMessages.slice(0, snap.apiLen);
        tui.messages = tui.messages.slice(0, snap.uiLen);
        redoStack.push({
          apiLen: snap.apiLen,
          uiLen: snap.uiLen,
          userText: snap.userText,
          removedApi,
          removedUi,
          forwardFiles,
          origChanges: snap.fileChanges,
        });
        if (snap.userText) tui.input = snap.userText;
        autoSave();
        const fileCount = snap.fileChanges.length;
        tui.flash(fileCount ? `/undo: ${fileCount} fayl qaytarildi` : "/undo: oxirgi xabar qaytarildi");
        tui.render();
        return;
      }
      if (cmd === "/redo") {
        const r = redoStack.pop();
        if (!r) {
          tui.flash("Tiklaydigan qadam yo'q");
          return;
        }
        for (const ff of r.forwardFiles) {
          if (ff.existed) {
            fs.mkdirSync(path.dirname(ff.target), { recursive: true });
            fs.writeFileSync(ff.target, ff.content, "utf8");
          } else if (fs.existsSync(ff.target)) {
            fs.unlinkSync(ff.target);
          }
        }
        apiMessages.push(...r.removedApi);
        tui.messages.push(...r.removedUi);
        undoStack.push({ apiLen: r.apiLen, uiLen: r.uiLen, userText: r.userText, fileChanges: r.origChanges });
        autoSave();
        tui.flash("/redo: qayta tiklandi");
        tui.render();
        return;
      }
      if (cmd === "/save") {
        if (arg) currentSessionTitle = arg;
        const id = saveSession(apiMessages, cfg, activeRoot, {
          id: currentSessionId || makeSessionId(),
          title: currentSessionTitle,
          uiMessages: tui.messages,
          usage: sessionUsage,
          force: true,
        });
        currentSessionId = id;
        tui.flash(`Saqlandi: ${currentSessionTitle || id}`);
        return;
      }
      if (cmd === "/cd") {
        if (!arg) {
          tui.addMessage({ role: "system", text: `Papka: ${activeRoot}` });
          return;
        }
        const target = path.resolve(activeRoot, arg.replace(/^~/, os.homedir()));
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
          activeRoot = target;
          tui.flash(`cd → ${shortCwd(activeRoot)}`);
        } else {
          tui.addMessage({ role: "tool", ok: false, text: `Papka topilmadi: ${arg}` });
        }
        return;
      }
      if (cmd === "/think") {
        tui.thinkExpanded = !tui.thinkExpanded;
        tui.flash(`Thoughts: ${tui.thinkExpanded ? "expanded" : "collapsed"}`);
        return;
      }
      if (cmd === "/stats" || cmd === "/cost") {
        const maxCtx = Number(cfg.contextLength || guessContextLength(cfg.model));
        const pct = maxCtx > 0 ? ((sessionUsage.ctxTokens / maxCtx) * 100).toFixed(1) : "0.0";
        tui.addMessage({
          role: "assistant",
          text: [
            `Model: ${cfg.model}`,
            `Context: ${formatTokens(sessionUsage.ctxTokens)} / ${formatTokens(maxCtx)} (${pct}%)`,
            `Tokens: in ${formatTokens(sessionUsage.inTokens)} · out ${formatTokens(sessionUsage.outTokens)}`,
            `Cost: ${formatCost(sessionUsage.costUsd)} (${sessionUsage.requests} so'rov)`,
          ].join("\n"),
        });
        return;
      }
      if (cmd === "/status" || cmd === "/settings") {
        const keyInfo = maskApiKey(resolveApiKey(cfg));
        tui.addMessage({
          role: "system",
          text: `revilend-code v${VERSION} | ${cfg.provider} | ${cfg.model} | key: ${keyInfo} | theme: ${cfg.theme} | dir: ${shortCwd(activeRoot)}`,
        });
        return;
      }
      if (cmd === "/git") {
        try {
          const out = execSync("git status -sb", { cwd: activeRoot, encoding: "utf8" }).trim();
          tui.addMessage({ role: "assistant", text: out || "Clean repo." });
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `git xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/diff") {
        try {
          const out = execSync("git diff --no-color", { cwd: activeRoot, encoding: "utf8" }).trim();
          if (!out) tui.addMessage({ role: "system", text: "O'zgarishlar yo'q (clean git diff)." });
          else tui.addMessage({ role: "diff", title: "git diff", text: out });
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `diff xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/mcp") {
        if (arg === "reload" || arg === "connect") {
          tui.flash("MCP ulanmoqda...", 3000);
          mcpSummary = await mcp.reload(activeRoot);
          tui.render();
        }
        if (!mcpSummary.total) {
          tui.addMessage({
            role: "system",
            text: "MCP server topilmadi. ~/.config/revilend-code/mcp.json yoki opencode.json ga mcpServers qo'shing, keyin /mcp reload yozing.",
          });
        } else {
          const lines = mcpSummary.servers.map((s) =>
            `${s.status === "online" ? "●" : "○"} ${s.name} — ${s.status} (${s.toolCount} tool)${s.error ? ` [${s.error}]` : ""}`
          );
          tui.addMessage({
            role: "assistant",
            text: `MCP (${mcpSummary.online}/${mcpSummary.total} online, ${mcpSummary.toolCount} tool)\n` + lines.join("\n") + "\n\nQayta ulash: /mcp reload",
          });
        }
        return;
      }
      if (cmd === "/serve") {
        if (liveServer) {
          liveServer.close();
          liveServer = null;
          tui.flash("Live preview to'xtatildi");
          return;
        }
        const port = Number(arg) || 8787;
        try {
          liveServer = startLiveServer(activeRoot, port, getTheme(cfg.theme));
          tui.addMessage({ role: "tool", ok: true, text: `Live preview: http://127.0.0.1:${port}` });
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `Serve xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/copy") {
        const lastAi = [...tui.messages].reverse().find((x) => x.role === "assistant" && x.text);
        if (!lastAi) {
          tui.flash("Nusxalash uchun javob yo'q");
          return;
        }
        let target = lastAi.text;
        if (arg.toLowerCase() === "code") {
          const blocks = [...lastAi.text.matchAll(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g)];
          if (!blocks.length) {
            tui.flash("Oxirgi javobda kod bloki topilmadi");
            return;
          }
          target = blocks[blocks.length - 1][1].trim();
        }
        const res = copyToClipboard(target);
        if (res.ok) tui.flash(`Nusxalandi (${res.method})`);
        else tui.addMessage({ role: "system", text: "Clipboard topilmadi (termux-api o'rnating)." });
        return;
      }
      if (cmd === "/effort") {
        const sub = String(arg || "").trim().toLowerCase();
        const allowed = ["auto", "low", "medium", "high", "off"];
        if (allowed.includes(sub)) {
          cfg.effort = sub;
          saveConfig(cfg);
          tui.addMessage({ role: "system", text: `/effort → ${cfg.effort} (OpenRouter reasoning)` });
          tui.flash(`Effort: ${cfg.effort}`);
        } else {
          tui.addMessage({ role: "system", text: `Hozirgi effort: \`${cfg.effort || "auto"}\`\nIshlatish: /effort auto | low | medium | high | off` });
        }
        return;
      }
      if (cmd === "/codemode") {
        const sub = arg.trim().toLowerCase();
        if (sub === "on") cfg.codemode = true;
        else if (sub === "off") cfg.codemode = false;
        else cfg.codemode = !cfg.codemode;
        saveConfig(cfg);
        const modeTxt = cfg.codemode ? "ON (ixcham MCP katalog -> execute)" : "OFF (to'liq MCP sxemalar)";
        tui.addMessage({ role: "system", text: `/codemode → ${modeTxt}` });
        tui.flash(`Code Mode: ${cfg.codemode ? "ON" : "OFF"}`);
        return;
      }
      if (cmd === "/context") {
        const mcpTools = mcp.getToolSchemas();
        const bd = estimateContextBreakdown(apiMessages, TOOL_SCHEMAS, mcpTools);
        const lines = [
          `System:      ${formatTokens(bd.system)} tok`,
          `Built-in:    ${formatTokens(bd.tools)} tok (${TOOL_SCHEMAS.length} tools)`,
          `MCP schemas: ${formatTokens(bd.mcp)} tok (${mcpTools.length} tools)`,
          `User:        ${formatTokens(bd.user)} tok`,
          `Assistant:   ${formatTokens(bd.assistant)} tok`,
          `Tool output: ${formatTokens(bd.tool_output)} tok`,
          `Images:      ${formatTokens(bd.images)} tok`,
          `Total est:   ${formatTokens(bd.total)} tok`,
        ];
        tui.addMessage({ role: "system", text: lines.join("\n") });
        tui.flash(`Kontekst: ~${formatTokens(bd.total)} tok`);
        return;
      }
      if (cmd === "/compact") {
        const nonSys = apiMessages.slice(1);
        if (nonSys.length <= 4) {
          tui.flash("Chat hali qisqa — /compact shart emas");
          return;
        }
        const beforeTok = Math.ceil(JSON.stringify(apiMessages).length / 4);
        const keep = nonSys.slice(-4);
        const older = nonSys.slice(0, -4);
        const digestSrc = older
          .map((m) => `${m.role.toUpperCase()}: ${String(m.content || "").replace(/\s+/g, " ").slice(0, 260)}`)
          .join("\n")
          .slice(0, 5000);
        tui.startBusy("Kontekst siqilmoqda...");
        let summary = "";
        try {
          const resp = await callChatCompletion(
            cfg,
            [
              { role: "system", content: "Summarize this prior coding conversation into concise bullet points preserving decisions, edited file paths, and key facts. Reply in 4-8 bullets max." },
              { role: "user", content: digestSrc },
            ],
            [],
            { disableTools: true, maxRetries: 1 }
          );
          summary = String(resp.choices?.[0]?.message?.content || "").trim();
        } catch {}
        tui.stopBusy();
        if (!summary) {
          summary = older
            .filter((m) => m.role === "user" && m.content)
            .slice(-6)
            .map((m) => `- ${String(m.content).replace(/\s+/g, " ").slice(0, 100)}`)
            .join("\n");
        }
        apiMessages = [
          apiMessages[0],
          { role: "system", content: `Compact summary of earlier conversation:\n${summary}` },
          ...keep,
        ];
        const afterTok = Math.ceil(JSON.stringify(apiMessages).length / 4);
        sessionUsage.ctxTokens = afterTok;
        tui.setUsage(sessionUsage);
        autoSave();
        tui.addMessage({ role: "system", text: `/compact: ${formatTokens(beforeTok)} → ${formatTokens(afterTok)} tok` });
        tui.flash(`Siqildi: ${formatTokens(beforeTok)} → ${formatTokens(afterTok)}`);
        return;
      }
      if (cmd === "/image") {
        const parts = arg.trim().split(/\s+/);
        const imgPath = parts.shift() || "";
        const promptText = parts.join(" ").trim() || (cfg.lang === "en" ? "Describe this image and help with any code or error visible." : "Ushbu rasmni tahlil qilib, ko'rinib turgan kod yoki xato bo'yicha yordam bering.");
        if (!imgPath) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "Usage: /image <path> [prompt]" : "Ishlatish: /image <rasm_yo'li> [savol]" });
          return;
        }
        let img;
        try {
          img = loadImageDataUrl(imgPath);
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: e.message });
          return;
        }
        tui.addMessage({ role: "user", text: `[image: ${img.name}] ${promptText}` });
        tui.startBusy(cfg.lang === "en" ? "Analyzing image..." : "Rasm tahlil qilinmoqda...");
        try {
          const resp = await callChatCompletion(
            cfg,
            [
              { role: "system", content: buildSystemPrompt(activeRoot, "ask", cfg.lang) },
              {
                role: "user",
                content: [
                  { type: "text", text: promptText },
                  { type: "image_url", image_url: { url: img.dataUrl } },
                ],
              },
            ],
            [],
            {}
          );
          tui.stopBusy();
          apiMessages.push({ role: "user", content: `[image: ${img.name}] ${promptText}` });
          apiMessages.push({ role: "assistant", content: resp.content || "" });
          tui.addMessage({ role: "assistant", text: resp.content || "(empty response)" });
        } catch (e) {
          tui.stopBusy();
          tui.addMessage({ role: "tool", ok: false, text: `Vision xato (model rasmni qo'llamasa Gemini/OpenRouter vision model tanlang): ${e.message}` });
        }
        return;
      }
      if (cmd === "/voice") {
        let spoken = "";
        try {
          spoken = execSync("termux-speech-to-text", { encoding: "utf8", timeout: 25000 }).trim();
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: "termux-speech-to-text ishlamadi (pkg install termux-api va Termux:API ilovasini tekshiring)." });
          return;
        }
        if (!spoken) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "No speech detected." : "Ovoz aniqlanmadi." });
          return;
        }
        tui.flash(`Voice: ${spoken.slice(0, 32)}`);
        if (submitPromptRef) await submitPromptRef(spoken, tui.mode.id);
        return;
      }
      if (cmd === "/fetch") {
        if (!arg.trim()) {
          tui.addMessage({ role: "system", text: "Usage: /fetch <https://...>" });
          return;
        }
        tui.startBusy(cfg.lang === "en" ? "Fetching URL..." : "Sahifa yuklanmoqda...");
        try {
          const data = await fetchUrlText(arg.trim());
          tui.stopBusy();
          apiMessages.push({
            role: "user",
            content: `[FETCHED URL: ${data.url}]\n${data.text}`,
          });
          tui.addMessage({ role: "tool", ok: true, text: `Fetched ${data.url} (${data.text.length} chars)` });
          tui.flash("URL added to context");
        } catch (e) {
          tui.stopBusy();
          tui.addMessage({ role: "tool", ok: false, text: `Fetch xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/todo") {
        const items = loadTodos(activeRoot);
        const [sub, ...tRest] = arg.trim().split(/\s+/);
        const body = tRest.join(" ").trim();
        if (sub === "add" && body) {
          items.push({ text: body, done: false });
          saveTodos(activeRoot, items);
          tui.flash("Todo added");
        } else if (sub === "done") {
          const idx = Number(body) - 1;
          if (items[idx]) { items[idx].done = !items[idx].done; saveTodos(activeRoot, items); }
        } else if (sub === "del") {
          const idx = Number(body) - 1;
          if (items[idx]) { items.splice(idx, 1); saveTodos(activeRoot, items); }
        } else if (sub === "clear") {
          saveTodos(activeRoot, []);
          tui.flash("Todo cleared");
          return;
        }
        const cur = loadTodos(activeRoot);
        const text = cur.length
          ? cur.map((t, i) => `${i + 1}. [${t.done ? "x" : " "}] ${t.text}`).join("\n")
          : (cfg.lang === "en" ? "No todos. Add with: /todo add <task>" : "Ro'yxat bo'sh. Qo'shish: /todo add <vazifa>");
        tui.addMessage({ role: "assistant", text: `### Todo\n\n${text}` });
        return;
      }
      if (cmd === "/alias") {
        if (!cfg.aliases || typeof cfg.aliases !== "object") cfg.aliases = {};
        const [sub, ...aRest] = arg.trim().split(/\s+/);
        const restStr = aRest.join(" ").trim();
        if (!sub) {
          const entries = Object.entries(cfg.aliases);
          const list = entries.length
            ? entries.map(([k, v]) => `- \`/${k}\` → ${String(v).slice(0, 60)}`).join("\n")
            : (cfg.lang === "en" ? "No aliases. Use: /alias <name> <prompt>" : "Alias yo'q. Qo'shish: /alias <nom> <prompt>");
          tui.addMessage({ role: "assistant", text: `### Aliases\n\n${list}` });
          return;
        }
        if (sub === "del" && restStr) {
          delete cfg.aliases[restStr.replace(/^\//, "")];
          saveConfig(cfg);
          tui.flash(`Alias removed: ${restStr}`);
          return;
        }
        const name = sub.replace(/^\//, "").toLowerCase();
        if (restStr) {
          cfg.aliases[name] = restStr;
          saveConfig(cfg);
          tui.flash(`Alias saved: /${name}`);
          return;
        }
        if (cfg.aliases[name]) {
          if (submitPromptRef) await submitPromptRef(cfg.aliases[name], tui.mode.id);
          return;
        }
        tui.addMessage({ role: "system", text: `Alias not found: /${name}` });
        return;
      }
      if (cmd === "/tree") {
        const sendFlag = /\bsend\b/i.test(arg);
        const depthMatch = arg.match(/\b([1-5])\b/);
        const depth = depthMatch ? Number(depthMatch[1]) : 3;
        const tree = buildTree(activeRoot, depth);
        tui.addMessage({ role: "code", title: `tree (depth ${depth})`, text: tree });
        if (sendFlag) {
          apiMessages.push({ role: "user", content: `[PROJECT TREE]\n${tree}` });
          tui.flash("Tree attached to context");
        }
        return;
      }
      if (cmd === "/grep") {
        if (!arg.trim()) {
          tui.addMessage({ role: "system", text: "Usage: /grep <text>" });
          return;
        }
        const hits = grepProject(activeRoot, arg.trim());
        const text = hits.length
          ? hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join("\n")
          : `No matches for "${arg.trim()}"`;
        tui.addMessage({ role: "code", title: `grep: ${arg.trim()} (${hits.length})`, text });
        return;
      }
      if (cmd === "/snapshot") {
        const [sub, ...sRest] = arg.trim().split(/\s+/);
        const name = sRest.join(" ").trim();
        if (sub === "list") {
          const list = listSnapshots(activeRoot);
          const text = list.length
            ? list.map((s) => `- \`${s.name}\` (${s.count} files, ${s.createdAt.slice(0, 16)})`).join("\n")
            : "No snapshots yet.";
          tui.addMessage({ role: "assistant", text: `### Snapshots\n\n${text}` });
          return;
        }
        if (sub === "restore" && name) {
          try {
            const res = restoreSnapshot(activeRoot, name);
            tui.addMessage({ role: "tool", ok: true, text: `Restored ${res.restored} files from snapshot "${res.name}"` });
            tui.flash(`Snapshot restored: ${res.name}`);
          } catch (e) {
            tui.addMessage({ role: "tool", ok: false, text: e.message });
          }
          return;
        }
        const snap = createSnapshot(activeRoot, arg.trim());
        tui.addMessage({ role: "tool", ok: true, text: `Snapshot saved: ${snap.name} (${snap.count} files)` });
        tui.flash(`Snapshot: ${snap.name}`);
        return;
      }
      if (cmd === "/sys") {
        if (!arg.trim()) {
          tui.addMessage({ role: "system", text: customSysRole ? `Custom role: ${customSysRole}` : "Custom role: (none) — /sys <role> or /sys reset" });
          return;
        }
        if (arg.trim().toLowerCase() === "reset") {
          customSysRole = "";
          apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
          tui.flash("Custom role cleared");
          return;
        }
        customSysRole = arg.trim();
        apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
        tui.flash("Custom role updated");
        return;
      }
      if (cmd === "/pin") {
        const rel = arg.trim();
        if (!rel) {
          tui.addMessage({ role: "system", text: pinnedFiles.size ? `Pinned: ${[...pinnedFiles].join(", ")}` : "No pinned files. Use: /pin <file>" });
          return;
        }
        const abs = safeResolve(activeRoot, rel);
        if (!fs.existsSync(abs)) {
          tui.addMessage({ role: "tool", ok: false, text: `File not found: ${rel}` });
          return;
        }
        if (pinnedFiles.size >= 4 && !pinnedFiles.has(rel)) {
          tui.addMessage({ role: "system", text: "Max 4 pinned files. Unpin one with /unpin <file>." });
          return;
        }
        pinnedFiles.add(rel);
        apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
        tui.flash(`Pinned: ${rel}`);
        return;
      }
      if (cmd === "/unpin") {
        const rel = arg.trim();
        if (rel === "all") {
          pinnedFiles.clear();
          apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
          tui.flash("Unpinned all files");
          return;
        }
        if (pinnedFiles.delete(rel)) {
          apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
          tui.flash(`Unpinned: ${rel}`);
        } else {
          tui.addMessage({ role: "system", text: `Not pinned: ${rel}` });
        }
        return;
      }
      if (cmd === "/budget") {
        const v = arg.trim().toLowerCase();
        if (!v) {
          const lim = cfg.budgetUsd ? `$${Number(cfg.budgetUsd).toFixed(2)}` : "off";
          tui.addMessage({ role: "system", text: `Budget: ${lim} (used: $${(sessionUsage.costUsd || 0).toFixed(4)})` });
          return;
        }
        if (v === "off" || v === "0") {
          delete cfg.budgetUsd;
          saveConfig(cfg);
          tui.flash("Budget limit off");
          return;
        }
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) {
          tui.addMessage({ role: "system", text: "Usage: /budget <usd> | /budget off" });
          return;
        }
        cfg.budgetUsd = n;
        saveConfig(cfg);
        tui.flash(`Budget limit: $${n.toFixed(2)}`);
        return;
      }
      if (cmd === "/branch") {
        autoSave();
        const newId = `s_${Date.now()}`;
        const label = arg.trim() || `${currentSessionTitle || "Chat"} (branch)`;
        currentSessionId = newId;
        currentSessionTitle = label;
        autoSave();
        tui.flash(`Branched → ${label}`);
        tui.addMessage({ role: "tool", ok: true, text: `New branch session: ${label}` });
        return;
      }
      if (cmd === "/explain") {
        const [rel, range] = arg.trim().split(/\s+/);
        if (!rel) {
          tui.addMessage({ role: "system", text: "Usage: /explain <file> [start-end]" });
          return;
        }
        try {
          const abs = safeResolve(activeRoot, rel);
          const slice = readFileSlice(abs, range || "");
          tui.startBusy(cfg.lang === "en" ? `Explaining ${rel}...` : `${rel} tushuntirilmoqda...`);
          const resp = await callChatCompletion(
            cfg,
            [
              { role: "system", content: buildSystemPrompt(activeRoot, "ask", cfg.lang) },
              {
                role: "user",
                content: `Explain this code (${rel} lines ${slice.start}-${slice.end} of ${slice.total}) concisely:\n\n${slice.text}`,
              },
            ],
            [],
            {}
          );
          tui.stopBusy();
          tui.addMessage({ role: "assistant", text: resp.content || "(empty)" });
        } catch (e) {
          tui.stopBusy();
          tui.addMessage({ role: "tool", ok: false, text: `Explain xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/resume") {
        const list = listSessions().filter((s) => s.id !== currentSessionId);
        if (!list.length) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "No saved sessions to resume yet." : "Davom ettirish uchun saqlangan sessiya yo'q." });
          return;
        }
        const q = arg.trim().toLowerCase();
        const hit = q ? list.find((s) => (s.id || "").toLowerCase().includes(q) || (s.title || "").toLowerCase().includes(q)) : list[0];
        if (!hit) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? `Session not found: ${arg}` : `Sessiya topilmadi: ${arg}` });
          return;
        }
        if (loadSessionRef) loadSessionRef(hit.id);
        tui.flash(`Resumed: ${hit.title || hit.id}`);
        return;
      }
      if (cmd === "/run") {
        let autoFix = false;
        let shellCmd = arg.trim();
        if (shellCmd.startsWith("fix ")) {
          autoFix = true;
          shellCmd = shellCmd.slice(4).trim();
        }
        if (!shellCmd) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "Usage: /run <command> or /run fix <command>" : "Ishlatish: /run <buyruq> yoki /run fix <buyruq>" });
          return;
        }
        let out = "";
        let ok = true;
        try {
          out = execSync(shellCmd, { cwd: activeRoot, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] });
        } catch (e) {
          ok = false;
          out = `${e.stdout || ""}${e.stderr || ""}${e.message || ""}`;
        }
        const trimmed = (out || "(no output)").trim().slice(0, 3500);
        tui.addMessage({ role: "tool", ok, text: `$ ${shellCmd} (${ok ? "ok" : "error"})` });
        tui.addMessage({ role: "code", title: shellCmd, text: trimmed });
        if (!ok && autoFix) {
          if (submitPromptRef) await submitPromptRef(`Fix this command error.\nCommand: ${shellCmd}\nOutput:\n${trimmed}`, tui.mode.id);
        }
        return;
      }
      if (cmd === "/commit") {
        const doApply = arg.trim().toLowerCase() === "apply";
        let diff = "";
        let staged = true;
        try {
          diff = execSync("git diff --cached --no-color", { cwd: activeRoot, encoding: "utf8", timeout: 5000 }).trim();
          if (!diff) {
            staged = false;
            diff = execSync("git diff --no-color", { cwd: activeRoot, encoding: "utf8", timeout: 5000 }).trim();
          }
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `git diff xato: ${e.message}` });
          return;
        }
        if (!diff) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "No git changes for commit message." : "Commit uchun git o'zgarishlari yo'q." });
          return;
        }
        tui.startBusy(cfg.lang === "en" ? "Drafting commit message..." : "Commit xabari yozilmoqda...");
        try {
          const resp = await callChatCompletion(
            cfg,
            [
              { role: "system", content: "Write ONLY one concise Conventional Commit message line (max 72 chars, e.g. feat(tui): add /run command). No quotes, no markdown, no extra text." },
              { role: "user", content: diff.slice(0, 6000) },
            ],
            [],
            {}
          );
          tui.stopBusy();
          const msg = (resp.content || "").split("\n")[0].replace(/^["'`]+|["'`]+$/g, "").trim();
          if (!msg) {
            tui.addMessage({ role: "tool", ok: false, text: "Commit message empty." });
            return;
          }
          if (doApply) {
            if (!staged) execSync("git add -A", { cwd: activeRoot, timeout: 5000 });
            execSync(`git commit -m ${JSON.stringify(msg)}`, { cwd: activeRoot, encoding: "utf8", timeout: 8000 });
            tui.addMessage({ role: "tool", ok: true, text: `Committed: ${msg}` });
            tui.flash(`Committed: ${msg}`);
          } else {
            tui.addMessage({ role: "assistant", text: `\`${msg}\`\n\nApply: \`/commit apply\`` });
          }
        } catch (e) {
          tui.stopBusy();
          tui.addMessage({ role: "tool", ok: false, text: `Commit xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/lang") {
        const next = arg.toLowerCase();
        if (next === "uz" || next === "en") {
          cfg.lang = next;
          saveConfig(cfg);
          apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id, cfg.lang) };
          tui.flash(next === "en" ? "Language: English" : "Til: O'zbekcha");
        } else {
          tui.addMessage({ role: "system", text: `Lang: ${cfg.lang} — /lang uz | /lang en` });
        }
        return;
      }
      if (cmd === "/doctor") {
        const lines = [];
        const nodeVer = process.version;
        const nodeMajor = Number(nodeVer.replace(/^v/, "").split(".")[0] || 0);
        lines.push(`${nodeMajor >= 18 ? "✓" : "○"} Node.js: ${nodeVer}`);
        const hasBin = (b) => {
          try { execSync(`command -v ${b}`, { stdio: "ignore", timeout: 1000 }); return true; } catch { return false; }
        };
        lines.push(`${hasBin("git") ? "✓" : "○"} git: ${hasBin("git") ? "ok" : "topilmadi"}`);
        const clip = hasBin("termux-clipboard-set") ? "termux-clipboard-set" : hasBin("wl-copy") ? "wl-copy" : hasBin("xclip") ? "xclip" : hasBin("pbcopy") ? "pbcopy" : "OSC 52 fallback";
        lines.push(`✓ Clipboard: ${clip}`);
        const savedKeys = Object.entries(cfg.apiKeys || {}).filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}(${maskApiKey(v)})`);
        lines.push(`${savedKeys.length ? "✓" : "○"} API keys: ${savedKeys.length ? savedKeys.join(", ") : "yo'q (/connect)"}`);
        lines.push(`${mcpSummary.online ? "✓" : "○"} MCP: ${mcpSummary.online}/${mcpSummary.total} online (${mcpSummary.toolCount} tool)`);
        const ollama = await probeOllama(700);
        lines.push(`${ollama.online ? "✓" : "○"} Ollama: ${ollama.online ? `online (${ollama.models.length} model)` : "offline (127.0.0.1:11434)"}`);
        lines.push(`✓ Mode/Lang: ${tui.mode.label} · ${cfg.lang} · ${cfg.theme}`);
        tui.addMessage({ role: "assistant", text: `### RECODE Doctor (v${VERSION})\n\n` + lines.map((l) => `- ${l}`).join("\n") });
        return;
      }
      if (cmd === "/export") {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const rawName = arg ? (arg.endsWith(".md") ? arg : `${arg}.md`) : `recode-export-${stamp}.md`;
        try {
          const target = safeResolve(activeRoot, rawName);
          const md = [
            `# ${currentSessionTitle || "RECODE Session"}`,
            "",
            `- **Date:** ${new Date().toISOString()}`,
            `- **Model:** \`${cfg.model}\` (${cfg.provider})`,
            `- **Tokens:** in ${formatTokens(sessionUsage.inTokens)} · out ${formatTokens(sessionUsage.outTokens)}`,
            "",
          ];
          for (const m of tui.messages) {
            if (m.role === "user") md.push(`## User\n\n${m.text}\n`);
            else if (m.role === "assistant") md.push(`## Assistant\n\n${m.text}\n`);
            else if (m.role === "code") md.push(`\`\`\`\n// ${m.title || "code"}\n${m.text}\n\`\`\`\n`);
            else if (m.role === "diff") md.push(`\`\`\`diff\n${m.text}\n\`\`\`\n`);
          }
          fs.writeFileSync(target, md.join("\n"), "utf8");
          tui.flash(`Exported: ${path.relative(activeRoot, target)}`);
          tui.addMessage({ role: "tool", ok: true, text: `Exported → ${path.relative(activeRoot, target)}` });
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `Export xato: ${e.message}` });
        }
        return;
      }
      if (cmd === "/review") {
        let diff = "";
        try {
          diff = execSync("git diff --no-color", { cwd: activeRoot, encoding: "utf8", timeout: 5000 }).trim();
          if (!diff) diff = execSync("git diff --cached --no-color", { cwd: activeRoot, encoding: "utf8", timeout: 5000 }).trim();
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: `git diff xato: ${e.message}` });
          return;
        }
        if (!diff) {
          tui.addMessage({ role: "system", text: cfg.lang === "en" ? "No uncommitted git changes to review." : "Tekshirish uchun git diff o'zgarishlari yo'q." });
          return;
        }
        const leakPatterns = [
          { name: "OpenAI/OpenRouter Key", re: /\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{20,}/ },
          { name: "Google API Key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
          { name: "GitHub Token", re: /\bgh[pousr]_[A-Za-z0-9]{25,}/ },
          { name: "Private Key Block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
        ];
        const leaks = [];
        for (const line of diff.split("\n")) {
          if (!line.startsWith("+") || line.startsWith("+++")) continue;
          for (const lp of leakPatterns) {
            if (lp.re.test(line)) leaks.push(lp.name);
          }
        }
        const leakBanner = leaks.length ? `⚠ Possible secret leak detected in diff: ${[...new Set(leaks)].join(", ")}\n\n` : "";
        tui.startBusy(cfg.lang === "en" ? "Reviewing git diff..." : "git diff tekshirilmoqda...");
        try {
          const resp = await callChatCompletion(
            cfg,
            [
              { role: "system", content: buildSystemPrompt(activeRoot, "ask", cfg.lang) },
              {
                role: "user",
                content: `Review this git diff briefly for real bugs, security risks, and performance issues. Give max 6 concise bullets:\n\n${diff.slice(0, 6000)}`,
              },
            ],
            [],
            { disableTools: true, maxRetries: 1 }
          );
          const text = String(resp.choices?.[0]?.message?.content || "").trim();
          tui.addMessage({ role: "assistant", text: leakBanner + (text || "OK — muammo topilmadi.") });
        } catch (e) {
          tui.addMessage({ role: "tool", ok: false, text: leakBanner + e.message });
        } finally {
          tui.stopBusy();
        }
        return;
      }
      const aliasName = cmd.replace(/^\//, "").toLowerCase();
      if (cfg.aliases && cfg.aliases[aliasName]) {
        const expanded = arg ? `${cfg.aliases[aliasName]}\n${arg}` : cfg.aliases[aliasName];
        if (submitPromptRef) await submitPromptRef(expanded, tui.mode.id);
        return;
      }
      tui.addMessage({ role: "system", text: cfg.lang === "en" ? `Unknown command: ${cmd}. Type / to browse.` : `Noma'lum buyruq: ${cmd}. / yozib ro'yxatni ko'ring.` });
    },
    onPrompt: (submitPromptRef = async (text, mode) => {
      const turnSnap = { apiLen: apiMessages.length, uiLen: tui.messages.length, userText: text, fileChanges: [] };
      const touchedTargets = new Set();
      undoStack.push(turnSnap);
      if (undoStack.length > 20) undoStack.shift();
      redoStack = [];
      pushHistory(text);
      const expanded = expandFileMentions(activeRoot, text);
      const mcpCatalog = cfg.codemode ? `${buildCompactMcpCatalog(mcp.getToolSchemas())}\n- Batch independent tool calls in one execute script with Promise.allSettled; run edits plus verification in the same script when ready.` : "";
      apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, mode, cfg.lang) + (mcpCatalog ? `\n\n${mcpCatalog}` : "") };
      apiMessages.push({ role: "user", content: expanded.content });
      tui.addMessage({ role: "user", text });
      if (expanded.attached.length) {
        tui.addMessage({ role: "tool", ok: true, text: `Biriktirildi: ${expanded.attached.join(", ")}` });
      }
      tui.startBusy(`${prettifyModelName(cfg.model)} fikrlayapti...`);

      activeAbort = new AbortController();
      const signal = activeAbort.signal;
      try {
        const maxSteps = Math.max(1, Math.min(250, Number(process.env.RECODE_MAX_STEPS || cfg.maxSteps) || 120));
        let autoNudges = 0;
        let compactRetries = 0;
        let emptyRetries = 0;
        let prevStepHadTools = false;
        let hitStepLimit = false;
        for (let step = 0; step < maxSteps; step++) {
          if (signal.aborted) break;
          if (apiMessages.length > 48) pruneOldToolOutputs(apiMessages, 12, 1800);
          const allTools = [...TOOL_SCHEMAS, ASK_QUESTION_SCHEMA, EXECUTE_SCHEMA, SUBAGENT_SCHEMA, ...(cfg.codemode ? [] : mcp.getToolSchemas())];
          const stepStartAt = Date.now();
          let thinkStartAt = 0;
          let thinkEndAt = 0;
          const thinkId = `t_${++msgSeq}`;
          const replyId = `a_${++msgSeq}`;
          let accThink = "";
          let accText = "";
          let lastDraw = 0;

          let data;
          try {
            data = await streamChatCompletion(
            cfg,
            apiMessages,
            allTools,
            { disableTools: mode === "ask", signal },
            {
              onReasoning: (chunk) => {
                if (!thinkStartAt) thinkStartAt = Date.now();
                thinkEndAt = Date.now();
                accThink += chunk;
                if (!showThinking) return;
                tui.busyLabel = "O'ylayapman...";
                const now = Date.now();
                if (now - lastDraw >= 90) {
                  lastDraw = now;
                  tui.upsertMessage(thinkId, { role: "thinking", text: accThink, live: true });
                }
              },
              onContent: (chunk) => {
                accText += chunk;
                tui.busyLabel = "Yozayapman...";
                const now = Date.now();
                if (now - lastDraw >= 75) {
                  lastDraw = now;
                  tui.upsertMessage(replyId, { role: "assistant", text: accText });
                }
              },
              onRetry: (attempt, maxRetries, status, delayMs) => {
                tui.busyLabel = `${status} band · ${(delayMs / 1000).toFixed(1)}s (${attempt}/${maxRetries})`;
              },
            }
          );
          } catch (streamErr) {
            if (!signal.aborted && compactRetries < 2 && isContextOverflowError(streamErr.message)) {
              compactRetries += 1;
              pruneOldToolOutputs(apiMessages, 8, 600);
              const res = compactMessagesSafe(apiMessages, 6);
              if (res.compacted) apiMessages = res.messages;
              tui.addMessage({ role: "system", text: `Kontekst to'ldi — avtomatik siqilib qayta urinilmoqda (${compactRetries}/2)...` });
              tui.busyLabel = "Siqilmoqda va qayta urinilmoqda...";
              continue;
            }
            throw streamErr;
          }

          if (signal.aborted) break;
          const elapsedMs = Math.max(1, Date.now() - stepStartAt);
          const thinkMs = thinkStartAt ? Math.max(1, thinkEndAt - thinkStartAt) : 0;
          if (showThinking && accThink.trim()) {
            tui.upsertMessage(thinkId, { role: "thinking", text: accThink.trim(), live: false, ms: thinkMs });
          }

          const u = data.usage || {};
          const pTok = Number(u.prompt_tokens || 0) || 0;
          const cTok = Number(u.completion_tokens || 0) || 0;
          const estIn = pTok || Math.ceil(JSON.stringify(apiMessages).length / 4);
          const estOut = cTok || Math.ceil((accText + accThink).length / 4);
          let stepCost = Number(u.cost || u.total_cost || 0) || 0;
          if (!stepCost && !String(cfg.model || "").endsWith(":free")) {
            stepCost = estIn * Number(cfg.promptPrice || 0) + estOut * Number(cfg.completionPrice || 0);
          }
          sessionUsage.inTokens += estIn;
          sessionUsage.outTokens += estOut;
          sessionUsage.ctxTokens = estIn + estOut;
          sessionUsage.costUsd += stepCost;
          sessionUsage.requests += 1;
          tui.setUsage(sessionUsage);
          if (accText.trim()) {
            const sec = (elapsedMs / 1000).toFixed(1);
            const decodeSec = Math.max(0.05, Number(data.decodeMs || elapsedMs) / 1000);
            const tps = (estOut / decodeSec).toFixed(1);
            const ttftPart = data.ttftMs ? ` · ttft ${(data.ttftMs / 1000).toFixed(1)}s` : "";
            tui.upsertMessage(replyId, { role: "assistant", text: accText.trim(), meta: `${sec}s${ttftPart} · ${tps} tok/s` });
          }

          const calls = data.tool_calls || [];
          apiMessages.push({
            role: "assistant",
            content: accText || "",
            ...(calls.length ? { tool_calls: calls } : {}),
          });
          if (!calls.length) {
            const tailText = accText.trim().slice(-260);
            if (!tailText && emptyRetries < 1 && step < maxSteps - 1) {
              emptyRetries += 1;
              apiMessages.pop();
              apiMessages.push({ role: "user", content: "Your previous response was empty. Continue the task now." });
              tui.busyLabel = "Bo'sh javob — qayta urinilmoqda...";
              continue;
            }
            const announcedNext = /\b(now let me|next,? i(?:'ll| will)|let me (?:now )?(?:write|create|run|execute|export|check|inspect|build)|endi .*?(?:yozaman|ishga tushiraman|tekshiraman|eksport qilaman))\b/i.test(tailText);
            if (autoNudges < 2 && data.finishReason === "length" && step < maxSteps - 1) {
              autoNudges += 1;
              apiMessages.push({ role: "user", content: "Continue from where you left off. Do not repeat earlier text." });
              tui.busyLabel = `Davom ettirilmoqda (${autoNudges}/2)...`;
              continue;
            }
            if (autoNudges < 2 && prevStepHadTools && (!tailText || announcedNext) && step < maxSteps - 1) {
              autoNudges += 1;
              apiMessages.push({ role: "user", content: "Proceed immediately with the next tool call. Do not stop after announcing it." });
              tui.busyLabel = `Keyingi qadamga o'tilmoqda (${autoNudges}/2)...`;
              continue;
            }
            break;
          }
          prevStepHadTools = true;
          if (step === maxSteps - 1) hitStepLimit = true;

          for (const tc of calls) {
            if (signal.aborted) break;
            const rawName = tc.function.name;
            const hasKnownTool = (n) => n === "ask_question" || n === "execute" || n === "run_subagent" || mcp.hasTool(n) || TOOL_SCHEMAS.some((s) => s.function?.name === n);
            const resolved = repairToolName(rawName, hasKnownTool);
            const name = resolved.name;
            const matchedSchema = allTools.find((s) => s.function?.name === name) || null;
            const repaired = parseAndRepairArgs(tc.function.arguments || "{}", matchedSchema);
            tui.busyLabel = `${name}...`;
            if (!repaired.ok) {
              tui.addMessage({ role: "tool", ok: false, text: `${name} → JSON xatosi` });
              apiMessages.push({
                role: "tool",
                tool_call_id: tc.id,
                content: `ERROR: Malformed JSON arguments for ${name}: ${repaired.error}. Retry with valid JSON.`,
              });
              continue;
            }
            const parsedArgs = repaired.value;
            const rawArgs = repaired.raw;

            if (name === "ask_question") {
              tui.stopBusy();
              const picked = await tui.askQuestion(parsedArgs.question || "Tanlang:", parsedArgs.options || []);
              tui.addMessage({ role: "tool", ok: Boolean(picked), text: `Question → ${picked || "bekor qilindi"}` });
              apiMessages.push({
                role: "tool",
                tool_call_id: tc.id,
                content: picked ? `User selected: ${picked}` : "User dismissed the question.",
              });
              tui.startBusy("Davom etilmoqda...");
              continue;
            }

            if (name === "execute") {
              tui.addMessage({ role: "code", title: "execute · codemode", text: String(parsedArgs.code || "") });
              const cmRes = await runCodeMode(parsedArgs.code || "", {
                callTool: async (tName, tArgs) => {
                  const raw = typeof tArgs === "string" ? tArgs : JSON.stringify(tArgs || {});
                  if (mcp.hasTool(tName)) return await mcp.callTool(tName, raw);
                  return await executeTool(tName, raw, {
                    root: activeRoot,
                    planMode: mode === "plan",
                    autoYes: true,
                    theme: getTheme(cfg.theme),
                    askConfirm: async () => true,
                    onBeforeWrite: (info) => {
                      if (!touchedTargets.has(info.target)) {
                        touchedTargets.add(info.target);
                        turnSnap.fileChanges.push({
                          target: info.target,
                          relPath: info.relPath,
                          existed: info.existed,
                          prevContent: info.prevContent,
                        });
                      }
                    },
                  });
                },
                listTools: () => [
                  ...TOOL_SCHEMAS.map((s) => ({ name: s.function.name, desc: String(s.function.description || "").slice(0, 80) })),
                  ...mcp.getToolSchemas().map((s) => ({ name: s.function.name, desc: String(s.function.description || "").slice(0, 80) })),
                ],
              });
              const shortCm = String(cmRes).replace(/\s+/g, " ").slice(0, 70);
              tui.addMessage({ role: "tool", ok: !String(cmRes).startsWith("ERROR"), text: `execute → ${shortCm}` });
              apiMessages.push({ role: "tool", tool_call_id: tc.id, content: String(cmRes).slice(0, 16000) });
              continue;
            }

            if (name === "run_subagent") {
              tui.busyLabel = "Sub-agent ishlayapti...";
              const saRes = await runSubagent({
                task: parsedArgs.task || "",
                cfg,
                callChatCompletion,
                toolSchemas: TOOL_SCHEMAS,
                executeReadOnlyTool: async (tName, tArgs) =>
                  executeTool(tName, tArgs, {
                    root: activeRoot,
                    planMode: true,
                    autoYes: true,
                    theme: getTheme(cfg.theme),
                    askConfirm: async () => false,
                  }),
                signal,
              });
              const shortSa = String(saRes).replace(/\s+/g, " ").slice(0, 70);
              tui.addMessage({ role: "tool", ok: !String(saRes).startsWith("ERROR"), text: `subagent → ${shortSa}` });
              apiMessages.push({ role: "tool", tool_call_id: tc.id, content: String(saRes).slice(0, 8000) });
              continue;
            }

            // Show live code / diff / command card BEFORE executing!
            if (name === "edit_file" && (parsedArgs.old_text !== undefined || parsedArgs.new_text !== undefined || parsedArgs.old_str !== undefined || parsedArgs.new_str !== undefined)) {
              const oTxt = parsedArgs.old_text ?? parsedArgs.old_str ?? "";
              const nTxt = parsedArgs.new_text ?? parsedArgs.new_str ?? "";
              const oldLines = String(oTxt).split("\n").map((l) => `- ${l}`);
              const newLines = String(nTxt).split("\n").map((l) => `+ ${l}`);
              tui.addMessage({ role: "diff", title: `edit_file · ${parsedArgs.path || ""}`, text: [...oldLines, ...newLines].join("\n") });
            } else if (name === "write_file" && parsedArgs.content) {
              tui.addMessage({ role: "code", title: `write_file · ${parsedArgs.path || ""}`, text: String(parsedArgs.content) });
            } else if (name === "run_bash" && parsedArgs.command) {
              tui.addMessage({ role: "code", title: "bash", text: `$ ${parsedArgs.command}` });
            } else if (mcp.hasTool(name)) {
              const codeArg = parsedArgs.code || parsedArgs.script || JSON.stringify(parsedArgs, null, 2);
              tui.addMessage({ role: "code", title: name.replace(/^mcp__/, "mcp · ").replace(/__/g, " "), text: String(codeArg) });
            }

            const isPlanWrite =
              mode === "plan" &&
              (name === "write_file" || name === "edit_file") &&
              isAllowedPlanFile(activeRoot, parsedArgs.path || "");
            const needsConfirm =
              !autoYes &&
              ((mode === "build" && (name === "write_file" || name === "edit_file" || name === "run_bash" || mcp.hasTool(name))) || isPlanWrite);

            if (needsConfirm) {
              tui.stopBusy();
              const detail = parsedArgs.path || parsedArgs.command || rawArgs.slice(0, 80);
              const ans = await tui.askConfirm(`${name}`, detail);
              if (ans === "all") autoYes = true;
              if (ans === "no") {
                tui.addMessage({ role: "tool", ok: false, text: `${name} rad etildi` });
                apiMessages.push({
                  role: "tool",
                  tool_call_id: tc.id,
                  content: "User denied this action.",
                });
                tui.startBusy("Davom etilmoqda...");
                continue;
              }
              tui.startBusy(`${name} bajarilmoqda...`);
            }

            const result = mcp.hasTool(name)
              ? await mcp.callTool(name, rawArgs)
              : await executeTool(name, rawArgs, {
                  root: activeRoot,
                  planMode: mode === "plan",
                  autoYes: true,
                  theme: getTheme(cfg.theme),
                  askConfirm: async () => true,
                  onBeforeWrite: (info) => {
                    if (!touchedTargets.has(info.target)) {
                      touchedTargets.add(info.target);
                      turnSnap.fileChanges.push({
                        target: info.target,
                        relPath: info.relPath,
                        existed: info.existed,
                        prevContent: info.prevContent,
                      });
                    }
                  },
                });
            const resStr = String(result);
            const shortRes = resStr.replace(/\s+/g, " ").slice(0, 70);
            tui.addMessage({ role: "tool", ok: !resStr.startsWith("ERROR"), text: `${name} → ${shortRes}` });
            apiMessages.push({ role: "tool", tool_call_id: tc.id, content: resStr.slice(0, 16000) });
          }
        }
        if (hitStepLimit) {
          tui.addMessage({ role: "system", text: `Step limiti tugadi (${maxSteps}/${maxSteps}) — davom etish uchun "continue" deb yozing.` });
        }
        notifyDone("revilend-code", "Javob tayyor");
      } catch (e) {
        if (e.name === "AbortError" || signal.aborted) {
          tui.addMessage({ role: "system", text: "So'rov to'xtatildi (Esc×2)." });
        } else {
          tui.addMessage({ role: "tool", ok: false, text: e.message });
        }
      } finally {
        autoSave();
        if (cfg.budgetUsd && (sessionUsage.costUsd || 0) >= Number(cfg.budgetUsd)) {
          tui.flash(`Budget reached: $${Number(sessionUsage.costUsd).toFixed(3)} / $${Number(cfg.budgetUsd).toFixed(2)}`);
        }
        activeAbort = null;
        tui.stopBusy();
      }
    }),
  });

  if (opts.plan) tui.modeIdx = 1;
  tui.start();
  mcp.reload(activeRoot).then((s) => {
    mcpSummary = s;
    if (s.online > 0) tui.flash(`MCP: ${s.online} online (${s.toolCount} tool)`, 3500);
    else tui.render();
  });

  if (opts.setup) {
    tui.openConnectModal();
  } else if (!resolveApiKey(cfg) && cfg.provider !== "ollama" && cfg.provider !== "lmstudio") {
    tui.flash("API key uchun /connect yozing", 5000);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.version) {
    console.log(`revilend-code ${VERSION}`);
    return;
  }

  const root = process.cwd();
  const cfg = loadConfig();
  if (opts.theme && THEMES[opts.theme.toLowerCase()]) {
    cfg.theme = opts.theme.toLowerCase();
  }

  if (opts.demoUi) {
    runDemoUi(cfg, root);
    return;
  }

  if (opts.prompt) {
    await runHeadlessPrompt(cfg, root, opts.prompt, opts);
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(`revilend-code v${VERSION} — interactive TUI requires a TTY. Use -p "prompt" or --demo-ui.`);
    return;
  }

  await startInteractiveTui(cfg, root, opts);
}

main();
