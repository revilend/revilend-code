// Zero-dependency MCP (Model Context Protocol) stdio JSON-RPC 2.0 client manager.

import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";

const CONFIG_DIR = path.join(os.homedir(), ".config", "revilend-code");
const CLIENT_VERSION = "0.19.3";
const DEFAULT_CONNECT_TIMEOUT_MS = Number(process.env.RECODE_MCP_CONNECT_TIMEOUT_MS) || 20000;
const DEFAULT_TOOL_TIMEOUT_MS = Number(process.env.RECODE_MCP_TIMEOUT_MS) || 90000;

function isAndroidTermux() {
  return process.platform === "android" || Boolean(process.env.TERMUX_VERSION);
}

function checkMcpSafetyGuard(serverName, toolName, args) {
  const srv = String(serverName || "").toLowerCase();
  const tool = String(toolName || "").toLowerCase();
  const isBlender = srv.includes("blender") || tool.includes("blender");
  if (!isBlender) return null;

  // Never allow factory/homefile resets over live MCP (disables the Blender MCP addon UI/session).
  const code = String(args?.code ?? args?.script ?? "");
  if (tool.includes("execute") && /bpy\.ops\.wm\.(read_factory_settings|read_homefile)\s*\(/.test(code)) {
    return "BLOCKED: bpy.ops.wm.read_factory_settings / read_homefile disables the live Blender MCP addon. Clear the scene by removing objects/meshes from bpy.data instead.";
  }

  // On Android/Termux, prevent calls known to freeze or drop Blender 5.x UI/MCP.
  const blockRender = isAndroidTermux() && process.env.RECODE_ALLOW_BLENDER_RENDER !== "1";
  if (blockRender) {
    if (tool === "get_viewport_screenshot") {
      return "BLOCKED: get_viewport_screenshot is disabled on Android Termux (freezes Blender MCP). Use non-render geometry/GLB QA scripts instead (set RECODE_ALLOW_BLENDER_RENDER=1 to override).";
    }
    if (tool.includes("execute") && /bpy\.ops\.render\.render\s*\(/.test(code)) {
      return "BLOCKED: bpy.ops.render.render is disabled on Android Termux (freezes Blender MCP). Use non-render QA checks instead (set RECODE_ALLOW_BLENDER_RENDER=1 to override).";
    }
  }
  return null;
}

export function loadMcpConfig(root) {
  const candidates = [
    path.join(root, ".mcp.json"),
    path.join(root, "mcp.json"),
    path.join(CONFIG_DIR, "mcp.json"),
  ];
  const merged = {};
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(fp, "utf8"));
      const servers = json.mcpServers || json.servers || {};
      for (const [name, def] of Object.entries(servers)) {
        if (def && def.command && !merged[name]) {
          merged[name] = {
            name,
            command: def.command,
            args: Array.isArray(def.args) ? def.args : [],
            env: def.env && typeof def.env === "object" ? def.env : {},
            disabled: Boolean(def.disabled),
            timeoutMs: Number(def.timeoutMs || def.timeout) > 0 ? Number(def.timeoutMs || def.timeout) : undefined,
            source: fp,
          };
        }
      }
    } catch {}
  }

  // Also pick up standard local OpenCode stdio MCP entries if defined
  const ocCandidates = [
    path.join(root, "opencode.json"),
    path.join(os.homedir(), ".config", "opencode", "opencode.json"),
  ];
  for (const fp of ocCandidates) {
    if (!fs.existsSync(fp)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(fp, "utf8"));
      const mcp = json.mcp || {};
      for (const [name, def] of Object.entries(mcp)) {
        if (merged[name] || !def || def.enabled === false) continue;
        if (def.type === "local" && Array.isArray(def.command) && def.command.length) {
          merged[name] = {
            name,
            command: def.command[0],
            args: def.command.slice(1),
            env: def.environment || def.env || {},
            disabled: false,
            source: fp,
          };
        }
      }
    } catch {}
  }

  return merged;
}

class StdioMcpClient {
  constructor(def) {
    this.def = def;
    this.proc = null;
    this.buf = "";
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.status = "idle"; // idle | connecting | online | offline
    this.error = "";
    this.lastStderr = "";
  }

  async connect(timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS) {
    this.close();
    if (this.def.disabled) {
      this.status = "offline";
      this.error = "disabled";
      return;
    }
    this.status = "connecting";
    this.error = "";

    try {
      this.proc = spawn(this.def.command, this.def.args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...this.def.env },
      });

      this.lastStderr = "";
      this.proc.stdout.setEncoding("utf8");
      this.proc.stdout.on("data", (chunk) => this.onData(chunk));
      if (this.proc.stderr) {
        this.proc.stderr.setEncoding("utf8");
        this.proc.stderr.on("data", (chunk) => {
          this.lastStderr = (this.lastStderr + chunk).slice(-600);
        });
      }
      if (this.proc.stdin) {
        this.proc.stdin.on("error", (err) => {
          this.status = "offline";
          this.error = err.message || "stdin error";
          this.rejectAll(err);
        });
      }
      this.proc.on("error", (err) => {
        this.status = "offline";
        this.error = err.message;
        this.rejectAll(err);
      });
      this.proc.on("exit", (code) => {
        const tail = this.lastStderr.trim().replace(/\s+/g, " ").slice(-180);
        if (this.status !== "offline") {
          this.status = "offline";
          this.error = `exit ${code ?? "?"}${tail ? ` — ${tail}` : ""}`;
        }
        this.rejectAll(new Error(`MCP exited (${code ?? "?"})${tail ? `: ${tail}` : ""}`));
      });

      await this.request(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "revilend-code", version: CLIENT_VERSION },
        },
        timeoutMs
      );
      this.notify("notifications/initialized", {});

      const listRes = await this.request("tools/list", {}, timeoutMs);
      this.tools = Array.isArray(listRes?.tools) ? listRes.tools : [];
      this.status = "online";
    } catch (e) {
      this.status = "offline";
      this.error = e.message || String(e);
      this.close();
    }
  }

  onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf("\n")) !== -1) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject, timer } = this.pending.get(msg.id);
          clearTimeout(timer);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {}
    }
  }

  request(method, params, timeoutMs = 15000) {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error("MCP server offline"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
        this.proc.stdin.write(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.status = "offline";
        this.error = err.message || String(err);
        reject(err);
      }
    });
  }

  notify(method, params) {
    if (!this.proc || !this.proc.stdin.writable) return;
    try {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {}
  }

  async callTool(toolName, args, timeoutMs = DEFAULT_TOOL_TIMEOUT_MS) {
    const effectiveTimeout = Number(this.def.timeoutMs) > 0 ? Number(this.def.timeoutMs) : timeoutMs;
    const res = await this.request("tools/call", { name: toolName, arguments: args || {} }, effectiveTimeout);
    if (Array.isArray(res?.content)) {
      return res.content
        .map((c) => (c.type === "text" ? c.text : `[${c.type}]`))
        .join("\n");
    }
    return JSON.stringify(res);
  }

  rejectAll(err) {
    for (const [, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  close() {
    this.rejectAll(new Error("MCP closed"));
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {}
      this.proc = null;
    }
  }
}


const MCP_CACHE_DIR = path.join(os.homedir(), ".cache", "revilend-code", "mcp-tools");
const MCP_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function mcpCachePath(def) {
  const key = JSON.stringify({ name: def.name, command: def.command, args: def.args || [], url: def.url || "" });
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
  return path.join(MCP_CACHE_DIR, `${hash}.json`);
}

function saveMcpToolCache(def, tools) {
  try {
    fs.mkdirSync(MCP_CACHE_DIR, { recursive: true });
    fs.writeFileSync(mcpCachePath(def), JSON.stringify({ updated: Date.now(), tools }), "utf8");
  } catch {}
}

function loadMcpToolCache(def) {
  try {
    const raw = JSON.parse(fs.readFileSync(mcpCachePath(def), "utf8"));
    if (raw && Array.isArray(raw.tools) && Date.now() - Number(raw.updated || 0) < MCP_CACHE_TTL_MS) {
      return raw.tools;
    }
  } catch {}
  return null;
}

export class McpManager {
  constructor() {
    this.clients = new Map();
    this.toolMap = new Map(); // namespaced -> { client, name }
  }

  async reload(root) {
    this.closeAll();
    const defs = loadMcpConfig(root);
    const entries = Object.values(defs);
    await Promise.all(
      entries.map(async (def) => {
        const client = new StdioMcpClient(def);
        this.clients.set(def.name, client);
        await client.connect();
        if (client.status === "online") {
          saveMcpToolCache(def, client.tools);
          for (const t of client.tools) {
            const safeSrv = def.name.replace(/[^a-zA-Z0-9_-]/g, "_");
            const safeTool = String(t.name).replace(/[^a-zA-Z0-9_-]/g, "_");
            this.toolMap.set(`mcp__${safeSrv}__${safeTool}`, { client, name: t.name, server: def.name, schema: t });
          }
        } else {
          const cached = loadMcpToolCache(def);
          if (cached && cached.length) client.cachedToolCount = cached.length;
        }
      })
    );
    return this.getSummary();
  }

  getSummary() {
    const servers = [];
    for (const [name, c] of this.clients.entries()) {
      servers.push({
        name,
        status: c.status,
        toolCount: c.tools.length,
        error: c.error,
        command: c.def.command,
      });
    }
    const online = servers.filter((s) => s.status === "online").length;
    return { total: servers.length, online, toolCount: this.toolMap.size, servers };
  }

  getToolSchemas() {
    const truncateDesc = (txt, max = 180) => {
      const clean = String(txt || "").replace(/\s+/g, " ").trim();
      return clean.length > max ? `${clean.slice(0, max - 1).trim()}…` : clean;
    };
    const compactSchema = (node, depth = 0) => {
      if (!node || typeof node !== "object" || depth > 5) return node;
      if (Array.isArray(node)) return node.map((item) => compactSchema(item, depth + 1));
      const clean = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === "$schema" || k === "title" || k === "examples" || k === "default") continue;
        if (k === "additionalProperties" && v === true) continue;
        if (k === "description") {
          clean.description = truncateDesc(v, depth === 0 ? 180 : 120);
        } else if (k === "properties" && v && typeof v === "object") {
          const props = {};
          for (const [pk, pv] of Object.entries(v)) props[pk] = compactSchema(pv, depth + 1);
          clean.properties = props;
        } else if (k === "items" || k === "anyOf" || k === "oneOf" || k === "allOf") {
          clean[k] = compactSchema(v, depth + 1);
        } else {
          clean[k] = v;
        }
      }
      return clean;
    };
    const out = [];
    for (const [nsName, info] of this.toolMap.entries()) {
      out.push({
        type: "function",
        function: {
          name: nsName,
          description: `[MCP:${info.server}] ${truncateDesc(info.schema.description || info.name, 180)}`,
          parameters: compactSchema(info.schema.inputSchema || { type: "object", properties: {} }),
        },
      });
    }
    return out;
  }

  hasTool(name) {
    return this.toolMap.has(name);
  }

  _registerTools(def, client) {
    const safeSrv = def.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    for (const [k, v] of this.toolMap.entries()) {
      if (v.server === def.name) this.toolMap.delete(k);
    }
    for (const t of client.tools) {
      const safeTool = String(t.name).replace(/[^a-zA-Z0-9_-]/g, "_");
      this.toolMap.set(`mcp__${safeSrv}__${safeTool}`, { client, name: t.name, server: def.name, schema: t });
    }
  }

  async reconnectServer(serverName) {
    const client = this.clients.get(serverName);
    if (!client) return false;
    await client.connect();
    if (client.status === "online") {
      saveMcpToolCache(client.def, client.tools);
      this._registerTools(client.def, client);
      return true;
    }
    return false;
  }

  async callTool(name, rawArgs) {
    let info = this.toolMap.get(name);
    if (!info) return `ERROR: MCP tool not found: ${name}`;
    let parsed = {};
    try {
      parsed = typeof rawArgs === "string" ? JSON.parse(rawArgs || "{}") : rawArgs || {};
    } catch (e) {
      return `ERROR: Malformed JSON arguments for ${name}: ${e.message}. Retry with valid JSON.`;
    }

    const guardMsg = checkMcpSafetyGuard(info.server, info.name, parsed);
    if (guardMsg) return guardMsg;

    const shouldReconnect = (msg) => /offline|closed|exited|epipe|broken pipe|not connected/i.test(String(msg || ""));

    if (info.client.status !== "online") {
      const ok = await this.reconnectServer(info.server);
      if (ok) info = this.toolMap.get(name) || info;
    }

    try {
      return await info.client.callTool(info.name, parsed);
    } catch (e) {
      if (shouldReconnect(e?.message)) {
        const ok = await this.reconnectServer(info.server);
        if (ok) {
          info = this.toolMap.get(name) || info;
          try {
            return await info.client.callTool(info.name, parsed);
          } catch (e2) {
            return `ERROR: MCP ${info.server}.${info.name} failed after reconnect: ${e2.message}`;
          }
        }
      }
      return `ERROR: MCP ${info.server}.${info.name} failed: ${e.message}`;
    }
  }

  closeAll() {
    for (const c of this.clients.values()) c.close();
    this.clients.clear();
    this.toolMap.clear();
  }
}
