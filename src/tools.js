// Workspace tools, strict safety guards, auto-diagnostics, and live preview server.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execSync, spawn } from "node:child_process";
import { card, formatDiffLines, paint } from "./ui.js";
import { BOLD } from "./themes.js";

const IGNORED = new Set([
  ".git",
  ".godot",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  ".cache",
]);

export function safeResolve(root, relPath) {
  const rootAbs = path.resolve(root);
  const target = path.resolve(rootAbs, String(relPath || "."));
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) {
    throw new Error(`Xavfsizlik: loyiha papkasidan tashqariga ruxsat yo'q -> ${relPath}`);
  }
  return target;
}


export function isAllowedPlanFile(root, relPath) {
  try {
    const abs = safeResolve(root, relPath);
    const rel = path.relative(path.resolve(root), abs).replace(/\\/g, "/");
    if (!rel.toLowerCase().endsWith(".md")) return false;
    return rel.startsWith(".recode/plans/") || rel.startsWith(".opencode/plans/");
  } catch {
    return false;
  }
}

export function generateAgentsMd(root) {
  const name = path.basename(path.resolve(root));
  const stack = [];
  const has = (p) => fs.existsSync(path.join(root, p));
  if (has("project.godot")) stack.push("Godot Engine (GDScript)");
  if (has("package.json")) stack.push("Node.js / JavaScript");
  if (has("pyproject.toml") || has("requirements.txt")) stack.push("Python");
  if (has("Cargo.toml")) stack.push("Rust");
  if (has("index.html")) stack.push("HTML / Web");
  if (has(".github/workflows")) stack.push("GitHub Actions CI");

  let scripts = [];
  if (has("package.json")) {
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
      if (pj.scripts && typeof pj.scripts === "object") {
        scripts = Object.entries(pj.scripts).map(([k, v]) => `- \`npm run ${k}\` — \`${v}\``);
      }
    } catch {}
  }

  const topEntries = [];
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (IGNORED.has(e.name)) continue;
      topEntries.push(`- ${e.isDirectory() ? e.name + "/" : e.name}`);
      if (topEntries.length >= 25) break;
    }
  } catch {}

  const lines = [
    `# AGENTS.md — ${name}`,
    "",
    "## Stack",
    ...(stack.length ? stack.map((s) => `- ${s}`) : ["- General repository"]),
    "",
    "## Structure",
    ...(topEntries.length ? topEntries : ["- (empty)"]),
  ];
  if (scripts.length) {
    lines.push("", "## Commands", ...scripts);
  }
  lines.push(
    "",
    "## Guidelines",
    "- Read existing files before editing; make minimal, focused changes.",
    "- Use `Plan` mode (`Tab`) for architecture review before large edits.",
    "- Verify changes with syntax checks or existing tests before finishing.",
    "- Never hardcode API keys, passwords, keystores, or tokens."
  );
  return lines.join("\n") + "\n";
}

export function getGitBranch(root) {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: root,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    })
      .toString("utf8")
      .trim();
  } catch {
    return "";
  }
}

export function syntaxCheck(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  try {
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      execSync(`node --check "${filePath}"`, { stdio: ["ignore", "pipe", "pipe"], timeout: 5000 });
      return "syntax ok (node)";
    }
    if (ext === ".py") {
      execSync(`python3 -m py_compile "${filePath}"`, { stdio: ["ignore", "pipe", "pipe"], timeout: 5000 });
      return "syntax ok (py_compile)";
    }
  } catch (err) {
    const msg = (err.stderr || err.message || "").toString().trim().slice(0, 300);
    return `SYNTAX ERROR: ${msg}`;
  }
  return "";
}

export const TOOL_SCHEMAS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List workspace files and folders.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, max_depth: { type: "integer" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 file with line numbers.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start_line: { type: "integer" },
          end_line: { type: "integer" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_text",
      description: "Search plain text or regex inside workspace files.",
      parameters: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string" } },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a file (asks approval with diff).",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace one unique text block in a file (asks approval with diff).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old_text: { type: "string" },
          new_text: { type: "string" },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_bash",
      description: "Run a shell command in project root (always asks approval).",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Fetch read-only text content from an HTTP/HTTPS URL.",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    },
  },
];

export function toolListFiles(root, args = {}) {
  const base = safeResolve(root, args.path || ".");
  const maxDepth = Number(args.max_depth || 3);
  if (!fs.existsSync(base)) return `ERROR: topilmadi -> ${args.path}`;
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= 200) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (IGNORED.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        if (depth < maxDepth) walk(full, depth + 1);
      } else {
        out.push(rel);
      }
      if (out.length >= 200) {
        out.push("... (limit 200)");
        return;
      }
    }
  };
  walk(base, 1);
  return out.length ? out.join("\n") : "(bo'sh papka)";
}

export function toolReadFile(root, args = {}) {
  const target = safeResolve(root, args.path);
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return `ERROR: fayl topilmadi -> ${args.path}`;
  }
  const lines = fs.readFileSync(target, "utf8").split(/\r?\n/);
  const start = Math.max(1, Number(args.start_line || 1));
  const end = Number(args.end_line || start + 249);
  const chunk = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`);
  const tail = end < lines.length ? `\n... (jami ${lines.length} qator)` : "";
  return (chunk.join("\n") + tail) || "(bo'sh fayl)";
}

export function toolSearchText(root, args = {}) {
  if (!args.pattern) return "ERROR: pattern bo'sh";
  const base = safeResolve(root, args.path || ".");
  const rx = new RegExp(args.pattern, "i");
  const hits = [];
  const walk = (dir) => {
    if (hits.length >= 60) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (IGNORED.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else {
        try {
          if (fs.statSync(full).size > 512_000) continue;
          const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (rx.test(lines[i])) {
              hits.push(`${path.relative(root, full)}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
              if (hits.length >= 60) return;
            }
          }
        } catch {
          continue;
        }
      }
    }
  };
  walk(base);
  return hits.length ? hits.join("\n") : "Hech nima topilmadi.";
}

export async function executeTool(name, rawArgs, ctx) {
  const { root, planMode, autoYes, askConfirm, theme, onBeforeWrite } = ctx;
  let args = {};
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch (err) {
    return `ERROR: JSON args parse failed: ${err.message}`;
  }

  try {
    if (name === "list_files") {
      console.log(paint("  ├─ list  ", theme.border) + paint(args.path || ".", theme.sub));
      return toolListFiles(root, args);
    }
    if (name === "read_file") {
      console.log(paint("  ├─ read  ", theme.border) + paint(args.path || "", theme.sub));
      return toolReadFile(root, args);
    }
    if (name === "search_text") {
      console.log(paint("  ├─ grep  ", theme.border) + paint(args.pattern || "", theme.sub));
      return toolSearchText(root, args);
    }
    if (name === "fetch_url") {
      const url = String(args.url || "");
      if (!/^https?:\/\//i.test(url)) return "ERROR: faqat http/https ruxsat etiladi.";
      console.log(paint("  ├─ fetch ", theme.border) + paint(url, theme.sub));
      const res = await fetch(url, { headers: { "User-Agent": "revilend-code/0.10.0" } });
      const text = (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return `HTTP ${res.status}\n${text.slice(0, 3500)}`;
    }
    if (name === "write_file") {
      if (planMode && !isAllowedPlanFile(root, args.path)) {
        return "BLOCKED: PLAN rejimida faqat .recode/plans/*.md yoki .opencode/plans/*.md yozish mumkin (Tab bilan Build rejimiga o'ting).";
      }
      const target = safeResolve(root, args.path);
      const existed = fs.existsSync(target);
      const old = existed ? fs.readFileSync(target, "utf8") : "";
      const next = String(args.content ?? "");
      console.log("");
      card(`write_file · ${args.path}`, formatDiffLines(old, next, theme), theme, theme.accent);
      if (!(await askConfirm("Saqlansinmi?", autoYes))) return "CANCELLED: rad etildi.";
      if (typeof onBeforeWrite === "function") onBeforeWrite({ target, relPath: String(args.path), existed, prevContent: old, nextContent: next });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, next, "utf8");
      const diag = syntaxCheck(target);
      console.log(paint(`  ✓ saqlandi: ${args.path}${diag ? `  (${diag})` : ""}`, theme.ok));
      return `OK: yozildi -> ${args.path}${diag ? ` | ${diag}` : ""}`;
    }
    if (name === "edit_file") {
      if (planMode && !isAllowedPlanFile(root, args.path)) {
        return "BLOCKED: PLAN rejimida faqat .recode/plans/*.md yoki .opencode/plans/*.md tahrirlash mumkin (Tab bilan Build rejimiga o'ting).";
      }
      const target = safeResolve(root, args.path);
      if (!fs.existsSync(target)) return `ERROR: fayl topilmadi -> ${args.path}`;
      const content = fs.readFileSync(target, "utf8");
      const oldText = String(args.old_text ?? "");
      const newText = String(args.new_text ?? "");
      const parts = content.split(oldText);
      if (parts.length === 1) return `ERROR: old_text topilmadi -> ${args.path}`;
      if (parts.length > 2) return `ERROR: old_text ${parts.length - 1} marta uchradi; aniqroq matn bering.`;
      const updated = parts[0] + newText + parts[1];
      console.log("");
      card(`edit_file · ${args.path}`, formatDiffLines(content, updated, theme), theme, theme.accent);
      if (!(await askConfirm("Qollansinmi?", autoYes))) return "CANCELLED: rad etildi.";
      if (typeof onBeforeWrite === "function") onBeforeWrite({ target, relPath: String(args.path), existed: true, prevContent: content, nextContent: updated });
      fs.writeFileSync(target, updated, "utf8");
      const diag = syntaxCheck(target);
      console.log(paint(`  ✓ tahrirlandi: ${args.path}${diag ? `  (${diag})` : ""}`, theme.ok));
      return `OK: tahrirlandi -> ${args.path}${diag ? ` | ${diag}` : ""}`;
    }
    if (name === "run_bash") {
      if (planMode) return "BLOCKED: PLAN rejimida buyruq bajarib bo'lmaydi (/agent ga o'ting).";
      const cmd = String(args.command || "").trim();
      if (!cmd) return "ERROR: buyruq bo'sh";
      console.log("");
      card("run_bash", [paint(`$ ${cmd}`, theme.primarySoft)], theme, theme.primary);
      if (!(await askConfirm("Bajarilsinmi?", autoYes))) return "CANCELLED: rad etildi.";
      try {
        const out = execSync(cmd, { cwd: root, encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] });
        console.log(paint("  ✓ exit 0", theme.ok));
        return `exit_code=0\n${out.slice(0, 3500)}`;
      } catch (err) {
        const code = err.status ?? 1;
        console.log(paint(`  ✗ exit ${code}`, theme.err));
        const out = `${err.stdout || ""}\n${err.stderr || ""}`.trim().slice(0, 3500);
        return `exit_code=${code}\n${out}`;
      }
    }
    return `ERROR: noma'lum tool -> ${name}`;
  } catch (err) {
    return `ERROR: ${err.message}`;
  }
}

export function startLiveServer(root, port, theme) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = reqUrl === "/" ? "index.html" : reqUrl.replace(/^\/+/, "");
      let filePath;
      try {
        filePath = safeResolve(root, rel);
      } catch {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        return res.end("Not found");
      }
      const ext = path.extname(filePath).toLowerCase();
      const mime =
        {
          ".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".json": "application/json",
          ".svg": "image/svg+xml",
          ".png": "image/png",
          ".jpg": "image/jpeg",
        }[ext] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime });
      fs.createReadStream(filePath).pipe(res);
    });

    server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${port}`;
      card("live preview", [paint(url, BOLD + theme.accent), paint("To'xtatish: Ctrl+C", theme.sub)], theme, theme.ok);
      try {
        if (process.platform === "darwin") {
          spawn("open", [url], { stdio: "ignore", detached: true }).unref();
        } else if (process.platform === "win32") {
          spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
        } else {
          const cmd = hasBin("termux-open-url") ? "termux-open-url" : "xdg-open";
          spawn(cmd, [url], { stdio: "ignore", detached: true }).unref();
        }
      } catch {}
    });
    server.on("error", (err) => {
      console.log(paint(`  ✗ port ${port}: ${err.message}`, theme.err));
      resolve();
    });
    process.once("SIGINT", () => {
      server.close(() => resolve());
    });
  });
}

export function listProjectFiles(root, max = 250) {
  const rootAbs = path.resolve(root);
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= max || depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= max) break;
      if (IGNORED.has(e.name)) continue;
      if (e.name.startsWith(".") && e.name !== ".github" && e.name !== ".recode" && e.name !== ".opencode") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        out.push(path.relative(rootAbs, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(rootAbs, 0);
  return out;
}

export function copyToClipboard(text) {
  const str = String(text || "");
  if (!str) return { ok: false, method: "empty" };
  const tryCmd = (bin, args = []) => {
    try {
      const res = spawn(bin, args, { stdio: ["pipe", "ignore", "ignore"] });
      res.on("error", () => {});
      res.stdin.end(str);
      return true;
    } catch {
      return false;
    }
  };
  const hasBin = (bin) => {
    try {
      execSync(`command -v ${bin}`, { stdio: "ignore", timeout: 1000 });
      return true;
    } catch {
      return false;
    }
  };
  if (hasBin("termux-clipboard-set") && tryCmd("termux-clipboard-set")) return { ok: true, method: "termux-clipboard-set" };
  if (hasBin("wl-copy") && tryCmd("wl-copy")) return { ok: true, method: "wl-copy" };
  if (hasBin("xclip") && tryCmd("xclip", ["-selection", "clipboard"])) return { ok: true, method: "xclip" };
  if (hasBin("pbcopy") && tryCmd("pbcopy")) return { ok: true, method: "pbcopy" };
  // OSC 52 fallback works in modern terminal emulators (including Termux)
  try {
    const b64 = Buffer.from(str, "utf8").toString("base64");
    if (b64.length < 100000 && process.stdout.isTTY) {
      process.stdout.write(`\x1b]52;c;${b64}\x07`);
      return { ok: true, method: "osc52" };
    }
  } catch {}
  return { ok: false, method: "none" };
}
