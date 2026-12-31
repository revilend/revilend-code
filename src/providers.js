// Preset OpenAI-compatible AI providers + live model fetching (pricing & context length) + custom endpoints.

export const PROVIDERS = {
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    envKey: "OPENROUTER_API_KEY",
    defaultModel: "recursive/flint-v1.1:free",
    note: "Many :free models",
    curated: [
      "recursive/flint-v1.1:free",
      "nvidia/nemotron-3-ultra:free",
      "deepseek/deepseek-chat-v3-0324:free",
      "qwen/qwen-2.5-coder-32b-instruct:free",
      "google/gemini-2.0-flash-exp:free",
      "meta-llama/llama-3.3-70b-instruct:free",
    ],
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
    defaultModel: "llama-3.3-70b-versatile",
    note: "Ultra-fast inference",
    curated: [
      "llama-3.3-70b-versatile",
      "llama-3.1-8b-instant",
      "qwen-qwq-32b",
      "gemma2-9b-it",
    ],
  },
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    note: "OpenAI-compat endpoint",
    curated: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    note: "Official API",
    curated: ["gpt-4o-mini", "gpt-4o", "o3-mini"],
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    envKey: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
    note: "Strong coding value",
    curated: ["deepseek-chat", "deepseek-reasoner"],
  },
  mistral: {
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    defaultModel: "codestral-latest",
    note: "Codestral coding",
    curated: ["codestral-latest", "mistral-large-latest", "mistral-small-latest"],
  },
  alibaba: {
    label: "Alibaba DashScope",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    envKey: "DASHSCOPE_API_KEY",
    defaultModel: "qwen-coder-plus",
    note: "Qwen Coder models",
    curated: ["qwen-coder-plus", "qwen-plus", "qwen-max"],
  },
  ollama: {
    label: "Ollama (local)",
    baseUrl: "http://127.0.0.1:11434/v1",
    envKey: "OLLAMA_API_KEY",
    defaultModel: "qwen2.5-coder:3b",
    note: "Offline / no key",
    curated: ["qwen2.5-coder:3b", "qwen2.5-coder:7b", "llama3.2:3b", "deepseek-r1:7b"],
  },
  lmstudio: {
    label: "LM Studio (local)",
    baseUrl: "http://127.0.0.1:1234/v1",
    envKey: "LMSTUDIO_API_KEY",
    defaultModel: "local-model",
    note: "Offline / no key",
    curated: ["local-model"],
  },
  custom: {
    label: "Custom OpenAI-compat",
    baseUrl: "",
    envKey: "CUSTOM_API_KEY",
    defaultModel: "",
    note: "Any /v1 API URL",
    curated: [],
  },
};

export function guessContextLength(modelId) {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("flint")) return 262144;
  if (id.includes("gemini-2") || id.includes("gemini-1.5")) return 1048576;
  if (id.includes("nemotron") || id.includes("kimi")) return 1048576;
  if (id.includes("deepseek")) return 65536;
  if (id.includes("codestral")) return 256000;
  if (id.includes("qwen")) return 131072;
  if (id.includes("gpt-4o")) return 128000;
  return 128000;
}

export function resolveApiKey(cfg) {
  if (cfg.apiKey && String(cfg.apiKey).trim()) return String(cfg.apiKey).trim();
  const preset = PROVIDERS[cfg.provider];
  if (preset && preset.envKey && process.env[preset.envKey]) {
    return process.env[preset.envKey].trim();
  }
  return "";
}

export function maskApiKey(key) {
  const s = String(key || "").trim();
  if (!s) return "(yo'q)";
  if (s.length <= 8) return "****";
  return `****${s.slice(-4)}`;
}

export async function fetchModels(cfg) {
  const baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
  const fallback = (PROVIDERS[cfg.provider]?.curated || []).map((id) => ({
    id,
    group: PROVIDERS[cfg.provider]?.label || cfg.provider,
    free: id.includes(":free"),
    contextLength: guessContextLength(id),
    promptPrice: 0,
    completionPrice: 0,
  }));
  if (!baseUrl) return fallback;

  try {
    const headers = { "User-Agent": "revilend-code/0.9.2" };
    const apiKey = resolveApiKey(cfg);
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    const res = await fetch(`${baseUrl}/models`, { headers, signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) return fallback;

    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    if (!list.length) return fallback;

    const mapped = list
      .map((m) => {
        const id = String(m.id || m.name || "").trim();
        if (!id) return null;
        const pricing = m.pricing || {};
        const promptPrice = Number(pricing.prompt || 0) || 0;
        const completionPrice = Number(pricing.completion || 0) || 0;
        const isFree = id.includes(":free") || (promptPrice === 0 && completionPrice === 0);
        const contextLength = Number(m.context_length || m.top_provider?.context_length || 0) || guessContextLength(id);
        return {
          id,
          group: PROVIDERS[cfg.provider]?.label || cfg.provider,
          free: Boolean(isFree),
          contextLength,
          promptPrice,
          completionPrice,
        };
      })
      .filter(Boolean);

    const curatedSet = new Set(PROVIDERS[cfg.provider]?.curated || []);
    mapped.sort((a, b) => {
      const ca = curatedSet.has(a.id) ? 0 : 1;
      const cb = curatedSet.has(b.id) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      if (a.free !== b.free) return a.free ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
    return mapped.slice(0, 150);
  } catch {
    return fallback;
  }
}

export async function callChatCompletion(cfg, messages, tools, options = {}) {
  const baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
  if (!baseUrl) throw new Error("baseUrl sozlanmagan. /connect orqali kiriting.");

  const isLocal = cfg.provider === "ollama" || cfg.provider === "lmstudio";
  const apiKey = resolveApiKey(cfg);
  if (!apiKey && !isLocal) {
    throw new Error(`API key topilmadi (${cfg.provider}). /connect buyrug'i bilan kiriting.`);
  }

  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "revilend-code/0.9.2",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (baseUrl.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = "https://revilend.uz";
    headers["X-Title"] = "revilend-code";
  }

  const payload = {
    model: cfg.model,
    messages,
    temperature: 0.2,
  };
  if (tools && tools.length && !options.disableTools) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 260).replace(/\s+/g, " ").trim();
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch {}
    if (res.status === 401) {
      throw new Error(`API kalit yaroqsiz (401: ${detail}). Yangi kalitni /connect orqali kiriting.`);
    }
    throw new Error(`HTTP ${res.status}: ${detail}`);
  }
  return JSON.parse(text);
}


export async function streamChatCompletion(cfg, messages, tools, options = {}, callbacks = {}) {
  const baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
  if (!baseUrl) throw new Error("baseUrl sozlanmagan. /connect orqali kiriting.");

  const isLocal = cfg.provider === "ollama" || cfg.provider === "lmstudio";
  const apiKey = resolveApiKey(cfg);
  if (!apiKey && !isLocal) {
    throw new Error(`API key topilmadi (${cfg.provider}). /connect buyrug'i bilan kiriting.`);
  }

  const headers = {
    "Content-Type": "application/json",
    "Accept": "text/event-stream",
    "User-Agent": "revilend-code/0.9.2",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (baseUrl.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = "https://revilend.uz";
    headers["X-Title"] = "revilend-code";
  }

  const payload = {
    model: cfg.model,
    messages,
    temperature: 0.2,
    stream: true,
  };
  if (tools && tools.length && !options.disableTools) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!res.ok) {
    const text = await res.text();
    let detail = text.slice(0, 260).replace(/\s+/g, " ").trim();
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch {}
    if (res.status === 401) {
      throw new Error(`API kalit yaroqsiz (401: ${detail}). Yangi kalitni /connect orqali kiriting.`);
    }
    throw new Error(`HTTP ${res.status}: ${detail}`);
  }

  const ct = String(res.headers.get("content-type") || "");
  if (!ct.includes("event-stream") || !res.body) {
    const json = await res.json();
    const m = json.choices?.[0]?.message || {};
    const r = m.reasoning_content || m.reasoning || "";
    const c = m.content || "";
    if (r && callbacks.onReasoning) callbacks.onReasoning(r);
    if (c && callbacks.onContent) callbacks.onContent(c);
    return { content: c, reasoning: r, tool_calls: m.tool_calls || [], usage: json.usage || null };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder("utf8");
  let sseBuf = "";
  let content = "";
  let reasoning = "";
  let usage = null;
  let inThinkTag = false;
  const toolMap = new Map();

  const emitContentChunk = (txt) => {
    if (!txt) return;
    let remaining = txt;
    while (remaining) {
      if (!inThinkTag) {
        const sIdx = remaining.indexOf("<think>");
        if (sIdx === -1) {
          content += remaining;
          if (callbacks.onContent) callbacks.onContent(remaining);
          break;
        }
        if (sIdx > 0) {
          const before = remaining.slice(0, sIdx);
          content += before;
          if (callbacks.onContent) callbacks.onContent(before);
        }
        inThinkTag = true;
        remaining = remaining.slice(sIdx + 7);
      } else {
        const eIdx = remaining.indexOf("</think>");
        if (eIdx === -1) {
          reasoning += remaining;
          if (callbacks.onReasoning) callbacks.onReasoning(remaining);
          break;
        }
        if (eIdx > 0) {
          const thinkPart = remaining.slice(0, eIdx);
          reasoning += thinkPart;
          if (callbacks.onReasoning) callbacks.onReasoning(thinkPart);
        }
        inThinkTag = false;
        remaining = remaining.slice(eIdx + 8);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = sseBuf.indexOf("\n")) !== -1) {
      const line = sseBuf.slice(0, nl).trim();
      sseBuf = sseBuf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      let chunk;
      try {
        chunk = JSON.parse(raw);
      } catch {
        continue;
      }
      if (chunk.usage) usage = chunk.usage;
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      const rChunk = delta.reasoning_content || delta.reasoning || "";
      if (rChunk) {
        reasoning += rChunk;
        if (callbacks.onReasoning) callbacks.onReasoning(rChunk);
      }
      if (delta.content) emitContentChunk(delta.content);
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolMap.has(idx)) {
            toolMap.set(idx, { id: tc.id || `call_${idx}`, type: "function", function: { name: "", arguments: "" } });
          }
          const entry = toolMap.get(idx);
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.function.name += tc.function.name;
          if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
        }
      }
    }
  }

  return {
    content,
    reasoning,
    tool_calls: [...toolMap.values()],
    usage,
  };
}
