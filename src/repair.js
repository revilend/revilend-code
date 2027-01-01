// OpenCode-inspired zero-dependency tool input repair, context classifier, and overflow compaction.

const TOOL_ALIASES = new Map([
  ["bash", "run_bash"],
  ["Bash", "run_bash"],
  ["shell", "run_bash"],
  ["Shell", "run_bash"],
  ["read", "read_file"],
  ["Read", "read_file"],
  ["write", "write_file"],
  ["Write", "write_file"],
  ["edit", "edit_file"],
  ["Edit", "edit_file"],
  ["ls", "list_dir"],
  ["list", "list_dir"],
  ["List", "list_dir"],
]);

const FIELD_ALIASES = new Map([
  ["cwd", "workdir"],
  ["old_str", "old_text"],
  ["new_str", "new_text"],
  ["filePath", "path"],
  ["file_path", "path"],
]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function repairToolName(name, hasTool) {
  if (!name || hasTool(name)) return { name, aliased: false };
  const mapped = TOOL_ALIASES.get(name);
  if (mapped && hasTool(mapped)) return { name: mapped, aliased: true };
  return { name, aliased: false };
}

function tryParseJson(raw) {
  if (typeof raw !== "string") return { ok: true, value: isObj(raw) ? raw : {} };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {}
  // Strip accidental markdown code fences or trailing commas from free models
  let cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  try {
    return { ok: true, value: JSON.parse(cleaned) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function coerceValue(value, schema, depth = 0) {
  if (depth > 6 || !isObj(schema)) return value;
  const type = Array.isArray(schema.type)
    ? schema.type.find((t) => t !== "null")
    : schema.type;

  if (type === "number" || type === "integer") {
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      if (Number.isFinite(n) && (type !== "integer" || Number.isSafeInteger(n))) return n;
    }
    return value;
  }
  if (type === "boolean") {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  }
  if (type === "array") {
    let arr = value;
    if (typeof value === "string") {
      const p = tryParseJson(value);
      if (p.ok && Array.isArray(p.value)) arr = p.value;
    }
    if (Array.isArray(arr) && isObj(schema.items)) {
      return arr.map((item) => coerceValue(item, schema.items, depth + 1));
    }
    if (!Array.isArray(arr) && isObj(schema.items)) {
      const single = coerceValue(value, schema.items, depth + 1);
      const itemType = schema.items.type;
      if (
        (itemType === "string" && typeof single === "string") ||
        (itemType === "boolean" && typeof single === "boolean") ||
        ((itemType === "number" || itemType === "integer") && typeof single === "number") ||
        (itemType === "object" && isObj(single))
      ) {
        return [single];
      }
    }
    return value;
  }
  if (type === "object") {
    let obj = value;
    if (typeof value === "string") {
      const p = tryParseJson(value);
      if (p.ok && isObj(p.value)) obj = p.value;
    }
    if (!isObj(obj)) return value;
    const props = isObj(schema.properties) ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const closed = schema.additionalProperties === false;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      // Rename common aliases if the target schema property exists and wasn't already supplied
      const aliasTarget = FIELD_ALIASES.get(k);
      const finalKey = aliasTarget && aliasTarget in props && !(aliasTarget in obj) ? aliasTarget : k;
      if (closed && !(finalKey in props)) continue;
      const pSchema = props[finalKey];
      if (!required.has(finalKey) && pSchema && isObj(pSchema) && typeof pSchema.type === "string" && pSchema.type !== "null") {
        if (v === null) continue;
        if (pSchema.type !== "object" && isObj(v) && Object.keys(v).length === 0) continue;
      }
      out[finalKey] = pSchema ? coerceValue(v, pSchema, depth + 1) : v;
    }
    return out;
  }
  return value;
}

export function parseAndRepairArgs(rawArgs, toolSchema) {
  const parsed = tryParseJson(rawArgs);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const params = toolSchema?.function?.parameters;
  const repaired = params && isObj(params) ? coerceValue(parsed.value, params, 0) : parsed.value;
  return { ok: true, value: repaired, raw: JSON.stringify(repaired) };
}

export function isContextOverflowError(msg) {
  return /\b(context[_ ]?length|maximum context|too many tokens|payload too large|request entity too large|token limit|prompt is too long|413)\b/i.test(
    String(msg || "")
  );
}

export function estimateContextBreakdown(apiMessages = [], builtInTools = [], mcpTools = []) {
  const est = (chars, cpt = 4.0) => (chars > 0 ? Math.round(chars / cpt) : 0);
  let systemChars = 0;
  let userChars = 0;
  let assistantChars = 0;
  let toolOutChars = 0;
  let imageTokens = 0;

  for (const m of apiMessages) {
    if (!m) continue;
    const role = m.role || "user";
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part) continue;
        if (part.type === "image_url") {
          imageTokens += 850;
        } else {
          const len = String(part.text || "").length;
          if (role === "system") systemChars += len;
          else if (role === "assistant") assistantChars += len;
          else userChars += len;
        }
      }
    } else {
      const len = String(m.content || "").length;
      if (role === "system") systemChars += len;
      else if (role === "tool") toolOutChars += len;
      else if (role === "assistant") {
        assistantChars += len;
        if (Array.isArray(m.tool_calls)) assistantChars += JSON.stringify(m.tool_calls).length;
      } else {
        userChars += len;
      }
    }
  }

  const toolsChars = builtInTools.length ? JSON.stringify(builtInTools).length : 0;
  const mcpChars = mcpTools.length ? JSON.stringify(mcpTools).length : 0;

  const out = {
    system: est(systemChars, 4.0),
    tools: est(toolsChars, 3.5),
    mcp: est(mcpChars, 3.5),
    user: est(userChars, 4.0),
    assistant: est(assistantChars, 3.5),
    tool_output: est(toolOutChars, 3.5),
    images: imageTokens,
  };
  out.total = out.system + out.tools + out.mcp + out.user + out.assistant + out.tool_output + out.images;
  return out;
}

export function pruneOldToolOutputs(apiMessages, keepRecentMsgs = 4, maxLen = 280) {
  let pruned = 0;
  const cutoff = Math.max(1, apiMessages.length - keepRecentMsgs);
  for (let i = 1; i < cutoff; i++) {
    const m = apiMessages[i];
    if (m && m.role === "tool" && typeof m.content === "string" && m.content.length > maxLen) {
      const origLen = m.content.length;
      m.content = `${m.content.slice(0, maxLen).trim()}\n... [pruned ${origLen - maxLen} chars]`;
      pruned += origLen - m.content.length;
    }
  }
  return pruned;
}

export function compactMessagesSafe(apiMessages, keepLast = 6) {
  if (!Array.isArray(apiMessages) || apiMessages.length <= keepLast + 1) return { compacted: false, messages: apiMessages };
  const sys = apiMessages[0];
  const rest = apiMessages.slice(1);
  // Move split boundary forward so we never leave an orphan role:"tool" message at start of keep[]
  let splitIdx = Math.max(0, rest.length - keepLast);
  while (splitIdx < rest.length && rest[splitIdx]?.role === "tool") splitIdx++;
  if (splitIdx <= 1) return { compacted: false, messages: apiMessages };

  const older = rest.slice(0, splitIdx);
  const keep = rest.slice(splitIdx);
  const digest = older
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      const txt = Array.isArray(m.content)
        ? m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" ")
        : String(m.content || "");
      const clean = txt.replace(/\s+/g, " ").trim().slice(0, 140);
      return clean ? `- ${m.role.toUpperCase()}: ${clean}` : "";
    })
    .filter(Boolean)
    .slice(-12)
    .join("\n");

  const next = [
    sys,
    { role: "system", content: `Auto-compacted summary of earlier turns:\n${digest || "- Earlier work truncated to fit context limit."}` },
    ...keep,
  ];
  return { compacted: true, messages: next };
}
