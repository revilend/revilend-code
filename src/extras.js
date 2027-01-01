import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".godot",
  "dist",
  "build",
  ".next",
  ".cache",
  "__pycache__",
  ".revilend",
]);

const TEXT_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".md", ".txt",
  ".py", ".gd", ".tscn", ".tres", ".sh", ".css", ".html", ".xml", ".yaml",
  ".yml", ".toml", ".cfg", ".ini", ".sql", ".kt", ".java", ".c", ".h",
  ".cpp", ".rs", ".go", ".gdshader",
]);

const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function buildTree(root, maxDepth = 3, maxEntries = 120) {
  const lines = [];
  let count = 0;

  function walk(dir, depth, prefix) {
    if (depth > maxDepth || count >= maxEntries) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries = entries
      .filter((e) => !SKIP_DIRS.has(e.name))
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of entries) {
      if (count >= maxEntries) {
        lines.push(`${prefix}... (truncated at ${maxEntries} entries)`);
        return;
      }
      count++;
      if (e.isDirectory()) {
        lines.push(`${prefix}${e.name}/`);
        walk(path.join(dir, e.name), depth + 1, prefix + "  ");
      } else {
        lines.push(`${prefix}${e.name}`);
      }
    }
  }

  lines.push(`${path.basename(root) || root}/`);
  walk(root, 1, "  ");
  return lines.join("\n");
}

export function grepProject(root, query, maxHits = 40) {
  const needle = String(query || "").toLowerCase();
  if (!needle) return [];
  const hits = [];

  function walk(dir) {
    if (hits.length >= maxHits) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (hits.length >= maxHits) return;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!TEXT_EXTS.has(ext) && e.name !== "Dockerfile" && e.name !== "Makefile") continue;
        try {
          const st = fs.statSync(full);
          if (st.size > 300_000) continue;
          const lines = fs.readFileSync(full, "utf8").split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(needle)) {
              const rel = path.relative(root, full);
              hits.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 140) });
              if (hits.length >= maxHits) return;
            }
          }
        } catch {}
      }
    }
  }

  walk(root);
  return hits;
}

export async function fetchUrlText(rawUrl, timeoutMs = 10000, maxChars = 6000) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("Only http/https URLs supported");
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(u.href, {
      signal: ac.signal,
      headers: { "User-Agent": "revilend-code/0.17.0" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    const raw = await res.text();
    let text = raw;
    if (ct.includes("html") || /^\s*<!doctype|^\s*<html/i.test(raw)) {
      text = raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .trim();
    }
    return { url: u.href, contentType: ct || "text/plain", text: text.slice(0, maxChars) };
  } finally {
    clearTimeout(timer);
  }
}

export function loadImageDataUrl(filePath, maxBytes = 4 * 1024 * 1024) {
  const expanded = filePath.startsWith("~/")
    ? path.join(process.env.HOME || "", filePath.slice(2))
    : filePath;
  const abs = path.resolve(expanded);
  if (!fs.existsSync(abs)) throw new Error(`Image not found: ${abs}`);
  const ext = path.extname(abs).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(`Unsupported image format: ${ext || "unknown"} (use png/jpg/webp/gif)`);
  const st = fs.statSync(abs);
  if (st.size > maxBytes) throw new Error(`Image too large (${Math.round(st.size / 1024)} KB, max 4 MB)`);
  const b64 = fs.readFileSync(abs).toString("base64");
  return { abs, name: path.basename(abs), mime, size: st.size, dataUrl: `data:${mime};base64,${b64}` };
}

function todoFile(root) {
  return path.join(root, ".revilend", "todo.json");
}

export function loadTodos(root) {
  try {
    const fp = todoFile(root);
    if (!fs.existsSync(fp)) return [];
    const data = JSON.parse(fs.readFileSync(fp, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function saveTodos(root, items) {
  const dir = path.join(root, ".revilend");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(todoFile(root), JSON.stringify(items, null, 2), "utf8");
}

function snapDir(root) {
  return path.join(root, ".revilend", "snapshots");
}

export function createSnapshot(root, name = "", maxFiles = 120, maxFileBytes = 200_000) {
  const label = (name || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)).replace(/[^a-zA-Z0-9._-]/g, "-");
  const files = {};
  let count = 0;

  function walk(dir) {
    if (count >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= maxFiles) return;
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!TEXT_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(full);
          if (st.size > maxFileBytes) continue;
          const rel = path.relative(root, full);
          files[rel] = fs.readFileSync(full, "utf8");
          count++;
        } catch {}
      }
    }
  }

  walk(root);
  const dir = snapDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, `${label}.json`);
  fs.writeFileSync(fp, JSON.stringify({ name: label, createdAt: new Date().toISOString(), count, files }), "utf8");
  return { name: label, count, file: fp };
}

export function listSnapshots(root) {
  const dir = snapDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        return { name: d.name || f.replace(/\.json$/, ""), count: d.count || 0, createdAt: d.createdAt || "" };
      } catch {
        return { name: f.replace(/\.json$/, ""), count: 0, createdAt: "" };
      }
    })
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
}

export function restoreSnapshot(root, name) {
  const fp = path.join(snapDir(root), `${name.replace(/\.json$/, "")}.json`);
  if (!fs.existsSync(fp)) throw new Error(`Snapshot not found: ${name}`);
  const data = JSON.parse(fs.readFileSync(fp, "utf8"));
  const entries = Object.entries(data.files || {});
  let restored = 0;
  for (const [rel, content] of entries) {
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(path.resolve(root))) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
    restored++;
  }
  return { name: data.name || name, restored };
}

export function readFileSlice(absPath, rangeStr = "", maxChars = 6000) {
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);
  const lines = fs.readFileSync(absPath, "utf8").split("\n");
  let start = 1;
  let end = lines.length;
  const m = String(rangeStr || "").match(/^(\d+)\s*[-:]\s*(\d+)$/);
  if (m) {
    start = Math.max(1, Number(m[1]));
    end = Math.min(lines.length, Math.max(start, Number(m[2])));
  }
  const numbered = [];
  for (let i = start; i <= end; i++) {
    numbered.push(`${i}: ${lines[i - 1]}`);
  }
  return { start, end, total: lines.length, text: numbered.join("\n").slice(0, maxChars) };
}
