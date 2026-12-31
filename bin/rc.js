#!/usr/bin/env node
// revilend-code (rc) v0.5.1 - OpenCode-style full-screen TUI AI coding agent for Termux & Desktop.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";

import { getTheme, THEMES, BOLD, DIM } from "../src/themes.js";
import { PROVIDERS, resolveApiKey, maskApiKey, guessContextLength, callChatCompletion } from "../src/providers.js";
import {
  card,
  formatDiffLines,
  notifyDone,
  paint,
  renderBanner,
  renderThemeGallery,
  startSpinner,
} from "../src/ui.js";
import { executeTool, getGitBranch, startLiveServer, TOOL_SCHEMAS } from "../src/tools.js";
import { McpManager } from "../src/mcp.js";
import { FullScreenTUI, formatCost, formatTokens } from "../src/tui.js";

const VERSION = "0.7.0";
const CONFIG_DIR = path.join(os.homedir(), ".config", "revilend-code");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");
const SESSIONS_DIR = path.join(CONFIG_DIR, "sessions");

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      return {
        provider: parsed.provider || "openrouter",
        baseUrl: parsed.baseUrl || PROVIDERS[parsed.provider]?.baseUrl || PROVIDERS.openrouter.baseUrl,
        model: parsed.model || PROVIDERS[parsed.provider]?.defaultModel || PROVIDERS.openrouter.defaultModel,
        apiKey: parsed.apiKey || "",
        theme: parsed.theme && THEMES[parsed.theme] ? parsed.theme : "amber",
      };
    }
  } catch {}
  return {
    provider: "openrouter",
    baseUrl: PROVIDERS.openrouter.baseUrl,
    model: PROVIDERS.openrouter.defaultModel,
    apiKey: "",
    theme: "amber",
  };
}

function saveConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
}

function parseArgs(argv) {
  const opts = { prompt: "", plan: false, yes: false, setup: false, demoUi: false, theme: "", version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-p" || a === "--prompt") opts.prompt = argv[++i] || "";
    else if (a === "--plan") opts.plan = true;
    else if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--setup") opts.setup = true;
    else if (a === "--demo-ui") opts.demoUi = true;
    else if (a === "--theme") opts.theme = argv[++i] || "";
    else if (a === "-v" || a === "--version") opts.version = true;
  }
  return opts;
}

function buildSystemPrompt(root, mode) {
  const modeText =
    mode === "plan"
      ? "MODE: PLAN (read-only). Inspect files and propose a concise plan. Do NOT edit files or run bash."
      : mode === "ask"
      ? "MODE: ASK (direct chat). Answer concisely without calling tools."
      : "MODE: BUILD. Inspect files before editing, make minimal clean edits, user approves every write/exec.";
  const parts = [
    `You are revilend-code v${VERSION}, a concise, practical AI coding agent running inside ${root}.`,
    modeText,
    "The user speaks Uzbek (O'zbekcha) by default. Always reply in natural Uzbek unless the user clearly writes in another language. If the user writes \"salom\", reply in Uzbek (never Spanish).",
  ];
  for (const rel of ["AGENTS.md", path.join(".revilend", "memory.md")]) {
    const fp = path.join(root, rel);
    if (fs.existsSync(fp)) {
      parts.push(`\n${rel}:\n${fs.readFileSync(fp, "utf8").slice(0, 3500)}`);
    }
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

function saveSession(messages, cfg, root) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const id = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const fp = path.join(SESSIONS_DIR, `${id}.json`);
  fs.writeFileSync(fp, JSON.stringify({ id, root, model: cfg.model, messages }, null, 2), "utf8");
  return id;
}

function listSessions() {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  return fs
    .readdirSync(SESSIONS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, 20)
    .map((f) => f.replace(/\.json$/, ""));
}

function readSession(id) {
  try {
    const fp = path.join(SESSIONS_DIR, `${id}.json`);
    if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, "utf8"));
  } catch {}
  return null;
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
    for (let step = 0; step < 6; step++) {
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
          autoYes: opts.yes,
          theme,
          ask: async () => "n",
        });
        messages.push({ role: "tool", tool_call_id: tc.id, content: String(res).slice(0, 6000) });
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
  let apiMessages = [{ role: "system", content: buildSystemPrompt(activeRoot, opts.plan ? "plan" : "build") }];
  let autoYes = Boolean(opts.yes);
  let liveServer = null;
  let activeAbort = null;
  const mcp = new McpManager();
  let mcpSummary = { total: 0, online: 0, toolCount: 0, servers: [] };
  const cleanupMcp = () => mcp.closeAll();
  process.once("exit", cleanupMcp);
  let sessionUsage = { inTokens: 0, outTokens: 0, ctxTokens: 0, costUsd: 0, requests: 0 };

  const tui = new FullScreenTUI({
    getConfig: () => cfg,
    getShortCwd: () => shortCwd(activeRoot),
    getMcpCount: () => mcpSummary.online || countMcpServers(activeRoot),
    listSessions,
    onAbort: () => {
      if (activeAbort) activeAbort.abort();
    },
    clearChat: () => {
      apiMessages = [{ role: "system", content: buildSystemPrompt(activeRoot, tui.mode.id) }];
      sessionUsage.ctxTokens = 0;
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
      cfg.provider = draft.provider;
      cfg.baseUrl = draft.baseUrl || PROVIDERS[draft.provider]?.baseUrl || "";
      if (draft.apiKey) cfg.apiKey = draft.apiKey;
      else if (draft.provider === "ollama" || draft.provider === "lmstudio") cfg.apiKey = "";
      if (!cfg.model || !PROVIDERS[draft.provider]?.curated?.includes(cfg.model)) {
        cfg.model = PROVIDERS[draft.provider]?.defaultModel || cfg.model;
      }
      saveConfig(cfg);
    },
    loadSessionById: (id) => {
      const data = readSession(id);
      if (!data) return;
      apiMessages = Array.isArray(data.messages) ? data.messages : apiMessages;
      tui.messages = [];
      for (const m of apiMessages) {
        if (m.role === "user") tui.addMessage({ role: "user", text: m.content });
        else if (m.role === "assistant" && m.content) tui.addMessage({ role: "assistant", text: m.content });
      }
    },
    onSlash: async (cmdLine) => {
      const [cmd, ...rest] = cmdLine.trim().split(/\s+/);
      const arg = rest.join(" ").trim();
      if (cmd === "/save") {
        const id = saveSession(apiMessages, cfg, activeRoot);
        tui.flash(`Saqlandi: ${id}`);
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
      tui.addMessage({ role: "system", text: `Noma'lum buyruq: ${cmd}. / yozib ro'yxatni ko'ring.` });
    },
    onPrompt: async (text, mode) => {
      apiMessages[0] = { role: "system", content: buildSystemPrompt(activeRoot, mode) };
      apiMessages.push({ role: "user", content: text });
      tui.addMessage({ role: "user", text });
      tui.startBusy(`${cfg.model.split("/").pop()} fikrlayapti...`);

      activeAbort = new AbortController();
      const signal = activeAbort.signal;
      try {
        for (let step = 0; step < 8; step++) {
          if (signal.aborted) break;
          const allTools = [...TOOL_SCHEMAS, ...mcp.getToolSchemas()];
          const data = await callChatCompletion(cfg, apiMessages, allTools, {
            disableTools: mode === "ask",
            signal,
          });
          if (signal.aborted) break;
          const u = data.usage || {};
          const pTok = Number(u.prompt_tokens || 0) || 0;
          const cTok = Number(u.completion_tokens || 0) || 0;
          const estIn = pTok || Math.ceil(JSON.stringify(apiMessages).length / 4);
          const estOut = cTok || Math.ceil(String(data.choices?.[0]?.message?.content || "").length / 4);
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
          const msg = data.choices?.[0]?.message || {};
          const calls = msg.tool_calls || [];
          apiMessages.push({
            role: "assistant",
            content: msg.content || "",
            ...(calls.length ? { tool_calls: calls } : {}),
          });

          if (msg.content && String(msg.content).trim()) {
            tui.addMessage({ role: "assistant", text: String(msg.content).trim() });
          }
          if (!calls.length) break;

          for (const tc of calls) {
            if (signal.aborted) break;
            const name = tc.function.name;
            const rawArgs = tc.function.arguments || "{}";
            tui.busyLabel = `${name}...`;
            let parsedArgs = {};
            try {
              parsedArgs = JSON.parse(rawArgs);
            } catch {}

            const needsConfirm =
              !autoYes &&
              mode === "build" &&
              (name === "write_file" || name === "edit_file" || name === "run_bash" || mcp.hasTool(name));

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
                  ask: async () => "y",
                });
            tui.addMessage({ role: "tool", ok: !String(result).startsWith("ERROR"), text: `${name} (${String(parsedArgs.path || parsedArgs.command || "").slice(0, 40)})` });
            apiMessages.push({ role: "tool", tool_call_id: tc.id, content: String(result).slice(0, 6000) });
          }
        }
        notifyDone("revilend-code", "Javob tayyor");
      } catch (e) {
        if (e.name === "AbortError" || signal.aborted) {
          tui.addMessage({ role: "system", text: "So'rov to'xtatildi (Esc×2)." });
        } else {
          tui.addMessage({ role: "tool", ok: false, text: e.message });
        }
      } finally {
        activeAbort = null;
        tui.stopBusy();
      }
    },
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
