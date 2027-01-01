// Zero-dependency OpenCode-style Code Mode (execute) + compact MCP catalog + depth-limited subagent.
import vm from "node:vm";

export const EXECUTE_SCHEMA = {
  type: "function",
  function: {
    name: "execute",
    description:
      "Run a short async JavaScript program to batch multiple tool/MCP calls in one turn (saves tokens & steps). Inside code: await tools.call(name, args), await tools.parallel([[name, args], ...]), await tools.list(). Return a concise JSON-serializable value or console.log().",
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description: "Async JavaScript body. Use await tools.call(name, args) and return summary.",
        },
      },
      required: ["code"],
    },
  },
};

export const SUBAGENT_SCHEMA = {
  type: "function",
  function: {
    name: "run_subagent",
    description:
      "Delegate a focused read-only research/inspection task to an isolated sub-agent (max 8 steps, depth 1). Returns only its concise final answer to keep main context clean.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Clear, self-contained task for the sub-agent (what to inspect/search and what to return).",
        },
      },
      required: ["task"],
    },
  },
};

export function buildCompactMcpCatalog(mcpToolSchemas = []) {
  if (!mcpToolSchemas.length) return "";
  const lines = mcpToolSchemas.map((s) => {
    const fn = s.function || {};
    const desc = String(fn.description || "").replace(/\s+/g, " ").trim().slice(0, 72);
    const req = Array.isArray(fn.parameters?.required) && fn.parameters.required.length
      ? ` req:[${fn.parameters.required.join(",")}]`
      : "";
    return `- ${fn.name}${req}: ${desc}`;
  });
  return `MCP tools available via execute({ code }) using await tools.call("<name>", args):\n${lines.join("\n")}`;
}

export async function runCodeMode(code, { callTool, listTools, timeoutMs = 60000 }) {
  const logs = [];
  const toolCalls = [];
  const maxLogs = 60;

  const sandboxTools = {
    async call(name, args = {}) {
      if (toolCalls.length >= 25) {
        throw new Error("Code Mode limit reached: max 25 tool calls per execute().");
      }
      const cleanName = String(name || "").trim();
      toolCalls.push(cleanName);
      const res = await callTool(cleanName, args);
      // Auto-parse JSON strings when convenient so code can read properties directly
      if (typeof res === "string") {
        const t = res.trim();
        if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
          try {
            return JSON.parse(t);
          } catch {}
        }
      }
      return res;
    },
    async parallel(items = []) {
      if (!Array.isArray(items)) throw new Error("tools.parallel expects an array of [name, args].");
      return Promise.all(
        items.map((item) => {
          const [n, a] = Array.isArray(item) ? item : [item?.name, item?.args];
          return sandboxTools.call(n, a || {});
        })
      );
    },
    async list() {
      return listTools();
    },
  };

  const sandboxConsole = {
    log: (...args) => {
      if (logs.length < maxLogs) {
        logs.push(args.map((a) => (typeof a === "string" ? a : safeStringify(a))).join(" "));
      }
    },
    warn: (...args) => sandboxConsole.log("[warn]", ...args),
    error: (...args) => sandboxConsole.log("[error]", ...args),
  };

  const context = vm.createContext({
    tools: sandboxTools,
    console: sandboxConsole,
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
  });

  const wrapped = `(async () => {\n${String(code || "")}\n})()`;
  let script;
  try {
    script = new vm.Script(wrapped, { filename: "codemode-exec.js" });
  } catch (e) {
    return `ERROR: Code Mode syntax error: ${e.message}`;
  }

  let timer;
  try {
    const promise = script.runInContext(context, { timeout: 5000 });
    const result = await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Code Mode timeout after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    const parts = [];
    if (toolCalls.length) parts.push(`calls(${toolCalls.length}): ${[...new Set(toolCalls)].join(", ")}`);
    if (logs.length) parts.push(`logs:\n${logs.join("\n")}`);
    if (result !== undefined) parts.push(`return:\n${typeof result === "string" ? result : safeStringify(result)}`);
    return (parts.join("\n\n") || "OK (no output)").slice(0, 6000);
  } catch (e) {
    return `ERROR: Code Mode failed: ${e.message}${logs.length ? `\nlogs:\n${logs.join("\n")}` : ""}`.slice(0, 6000);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function safeStringify(v) {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

const READ_ONLY_SUBAGENT_TOOLS = new Set(["read_file", "list_dir", "search_text", "find_files", "grep", "read", "list"]);

export async function runSubagent({
  task,
  cfg,
  callChatCompletion,
  toolSchemas,
  executeReadOnlyTool,
  maxSteps = 8,
  signal,
}) {
  const safeSchemas = (toolSchemas || []).filter((s) => READ_ONLY_SUBAGENT_TOOLS.has(s.function?.name));
  const messages = [
    {
      role: "system",
      content:
        "You are a focused read-only sub-agent inside revilend-code. Inspect files quickly using available tools and return a concise, factual final answer (under 250 words). Do not claim to have edited files.",
    },
    { role: "user", content: String(task || "").trim() },
  ];

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) return "ERROR: Sub-agent aborted.";
    const resp = await callChatCompletion(cfg, messages, safeSchemas, {
      disableTools: safeSchemas.length === 0,
      signal,
      maxRetries: 2,
    });
    const msg = resp.choices?.[0]?.message || {};
    const calls = msg.tool_calls || [];
    messages.push({
      role: "assistant",
      content: msg.content || "",
      ...(calls.length ? { tool_calls: calls } : {}),
    });
    if (!calls.length) {
      return String(msg.content || "").trim() || "(sub-agent returned empty response)";
    }
    const results = await Promise.all(
      calls.map(async (tc) => {
        const res = await executeReadOnlyTool(tc.function.name, tc.function.arguments || "{}");
        return { role: "tool", tool_call_id: tc.id, content: String(res).slice(0, 4000) };
      })
    );
    messages.push(...results);
  }
  return "Sub-agent reached step limit (8/8). Partial inspection completed.";
}
