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

export function resolveApiKey(cfg, providerOverride) {
  const pKey = providerOverride || cfg.provider;
  if (cfg.apiKeys && typeof cfg.apiKeys === "object") {
    const mapped = cfg.apiKeys[pKey];
    if (mapped && String(mapped).trim()) return String(mapped).trim();
  }
  if (!providerOverride && cfg.apiKey && String(cfg.apiKey).trim()) {
    return String(cfg.apiKey).trim();
  }
  const preset = PROVIDERS[pKey];
  if (preset && preset.envKey && process.env[preset.envKey]) {
    return process.env[preset.envKey].trim();
  }
  return "";
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener("abort", () => {
        clearTimeout(t);
        reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      }, { once: true });
    }
  });
}

const CERT_FAIL_RE = /(?:ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|HOSTNAME_MISMATCH|UNKNOWN_CA|certificate verify failed)/i;
const UNREACHABLE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "ECONNRESET"]);

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const num = Number(headerVal);
  if (Number.isFinite(num) && num > 0) return Math.min(num * 1000, 15000);
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt)) return Math.max(0, Math.min(dt - Date.now(), 15000));
  return 0;
}

async function fetchWithRetry(url, init, options = {}, onRetry = null) {
  const maxRetries = options.maxRetries ?? 3;
  let timeouts = 0;
  let lastRes = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res;
    try {
      res = await fetch(url, init);
    } catch (err) {
      const code = String(err?.cause?.code || err?.code || "");
      const msg = String(err?.message || "");
      if (options.signal?.aborted || err?.name === "AbortError") throw err;
      if (CERT_FAIL_RE.test(`${code} ${msg}`)) throw err;
      const isTimeout = err?.name === "TimeoutError" || /timeout/i.test(msg);
      if (isTimeout) timeouts += 1;
      const retryableNet = UNREACHABLE_CODES.has(code) || (isTimeout && timeouts <= 3);
      if (!retryableNet || attempt === maxRetries) throw err;
      const delayMs = Math.min(2000 * Math.pow(2, attempt), 10000);
      if (onRetry) onRetry(attempt + 1, maxRetries, code || "NET", delayMs);
      await sleepAbortable(delayMs, options.signal);
      continue;
    }
    lastRes = res;
    if (res.ok || !RETRYABLE_STATUS.has(res.status) || attempt === maxRetries) {
      return res;
    }
    const raMs = parseRetryAfterMs(res.headers.get("retry-after"));
    const delayMs = raMs > 0 ? raMs : Math.min(1200 * Math.pow(2, attempt), 8000);
    try { await res.text(); } catch {}
    if (onRetry) onRetry(attempt + 1, maxRetries, res.status, delayMs);
    await sleepAbortable(delayMs, options.signal);
  }
  return lastRes;
}

export function maskApiKey(key) {
  const s = String(key || "").trim();
  if (!s) return "(yo'q)";
  if (s.length <= 8) return "****";
  return `****${s.slice(-4)}`;
}

const VENDOR_LABELS = {
  google: "Google",
  openai: "OpenAI",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  "meta-llama": "Meta",
  meta: "Meta",
  nvidia: "Nvidia",
  mistralai: "Mistral",
  mistral: "Mistral",
  recursive: "Recursive",
  liquid: "Liquid",
  "z-ai": "Z-AI",
  "x-ai": "xAI",
  moonshotai: "Moonshot",
  cohere: "Cohere",
  minimax: "MiniMax",
  stepfun: "StepFun",
  "arcee-ai": "Arcee",
  alibaba: "Qwen",
  groq: "Groq",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

const NON_CHAT_RE = /(?:^|[-_/.:])(lyria|whisper|tts|imagen|veo|embed|embeddings?|rerank|moderation|dall-e|flux|sdxl|stable-diffusion|audio-preview|clip-preview|flash-image|pro-image|image-generation|batch)(?:$|[-_/.:])/i;

export function isNonChatModel(id) {
  return NON_CHAT_RE.test(String(id || ""));
}

export function detectModelVendor(id, provider = "openrouter") {
  const clean = String(id || "").replace(/^~+/, "").replace(/^models\//i, "").trim();
  const slashIdx = clean.indexOf("/");
  let key = "";
  if (slashIdx > 0) {
    key = clean.slice(0, slashIdx).toLowerCase();
  } else if (provider === "gemini" || /^gemini|^gemma/i.test(clean)) {
    key = "google";
  } else {
    key = String(provider || "openrouter").toLowerCase();
  }
  const label = VENDOR_LABELS[key] || (key.charAt(0).toUpperCase() + key.slice(1));
  const bucket = key === "google" || /^gemini|^gemma/i.test(clean) ? "google" : (provider === "gemini" ? "google" : provider);
  return { key, label, bucket };
}

const UPPER_TOKENS = new Set(["gpt", "glm", "lfm", "llm", "ai", "vl", "r1", "o1", "o3", "o4", "coder"]);
const DROP_TOKENS = new Set(["it", "instruct", "exp", "preview", "chat"]);

export function prettifyModelName(id, rawName = "") {
  const cleanId = String(id || "")
    .replace(/^~+/, "")
    .replace(/^models\//i, "")
    .replace(/:free$/i, "")
    .trim();

  // Prefer API display name when concise and clean (e.g. OpenRouter "Google: Gemma 4 26B")
  if (rawName && typeof rawName === "string") {
    let n = rawName.trim()
      .replace(/\(free\)/ig, "")
      .replace(/^[A-Za-z0-9\-._ ]+:\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (n && n.length <= 30 && !n.includes("/")) {
      return n;
    }
  }

  const slug = cleanId.includes("/") ? cleanId.slice(cleanId.lastIndexOf("/") + 1) : cleanId;
  const parts = slug.split("-").filter(Boolean);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i];
    const low = tok.toLowerCase();
    // Skip trailing noisy qualifiers when there are already >= 2 meaningful tokens
    if (i >= 2 && (DROP_TOKENS.has(low) || /^a\d+b$/i.test(low) || /^\d{4}$/.test(low))) continue;
    if (/^\d+(?:\.\d+)?b$/i.test(tok)) {
      out.push(tok.toUpperCase());
    } else if (/^v\d/i.test(tok)) {
      out.push(tok.toLowerCase());
    } else if (UPPER_TOKENS.has(low)) {
      out.push(tok.toUpperCase());
    } else if (/^\d/.test(tok)) {
      out.push(tok);
    } else {
      out.push(tok.charAt(0).toUpperCase() + tok.slice(1));
    }
  }
  return out.join(" ") || slug || cleanId;
}

export function buildModelItem(id, opts = {}) {
  const provider = opts.provider || "openrouter";
  const v = detectModelVendor(id, provider);
  const promptPrice = Number(opts.promptPrice || 0) || 0;
  const completionPrice = Number(opts.completionPrice || 0) || 0;
  const isFree = opts.free !== undefined
    ? Boolean(opts.free)
    : String(id || "").includes(":free") || (promptPrice === 0 && completionPrice === 0);
  const contextLength = Number(opts.contextLength || 0) || guessContextLength(id);
  return {
    id: String(id || "").trim(),
    displayName: prettifyModelName(id, opts.rawName || ""),
    vendor: v.key,
    vendorLabel: v.label,
    bucket: v.bucket,
    group: v.bucket === "google" ? "Google" : (PROVIDERS[provider]?.label || provider),
    free: isFree,
    contextLength,
    promptPrice,
    completionPrice,
  };
}

export async function fetchModels(cfg) {
  const baseUrl = String(cfg.baseUrl || "").replace(/\/+$/, "");
  const fallback = (PROVIDERS[cfg.provider]?.curated || [])
    .filter((id) => !isNonChatModel(id))
    .map((id) => buildModelItem(id, { provider: cfg.provider, free: id.includes(":free") || cfg.provider === "ollama" || cfg.provider === "lmstudio" }));
  if (!baseUrl) return fallback;

  try {
    const headers = { "User-Agent": "revilend-code/0.19.0" };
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
        if (!id || isNonChatModel(id)) return null;
        const pricing = m.pricing || {};
        const promptPrice = Number(pricing.prompt || 0) || 0;
        const completionPrice = Number(pricing.completion || 0) || 0;
        const isFree = id.includes(":free") || (promptPrice === 0 && completionPrice === 0);
        const contextLength = Number(m.context_length || m.top_provider?.context_length || 0) || guessContextLength(id);
        return buildModelItem(id, {
          provider: cfg.provider,
          rawName: m.id && m.name && m.name !== m.id ? m.name : "",
          free: isFree,
          contextLength,
          promptPrice,
          completionPrice,
        });
      })
      .filter(Boolean);

    const curatedSet = new Set(PROVIDERS[cfg.provider]?.curated || []);
    mapped.sort((a, b) => {
      const ca = curatedSet.has(a.id) ? 0 : 1;
      const cb = curatedSet.has(b.id) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      if (a.free !== b.free) return a.free ? -1 : 1;
      if (a.bucket !== b.bucket) return a.bucket === "google" ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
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
    "User-Agent": "revilend-code/0.19.0",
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

  const res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    ...(options.signal ? { signal: options.signal } : {}),
  }, options, options.onRetry || null);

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
    throw new Error(res.status === 429 ? `HTTP 429 (band): ${detail} — /models dan boshqa modelni tanlang.` : `HTTP ${res.status}: ${detail}`);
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
    "User-Agent": "revilend-code/0.19.0",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (baseUrl.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = "https://revilend.uz";
    headers["X-Title"] = "revilend-code";
  }

  const isOpenRouter = baseUrl.includes("openrouter.ai");
  const usePromptCache = isOpenRouter && cfg.promptCache !== false;
  const wireMessages = usePromptCache
    ? messages.map((msg, idx) => {
        if (msg && msg.role === "system" && idx === 0 && typeof msg.content === "string" && msg.content.length > 200) {
          return {
            ...msg,
            content: [{ type: "text", text: msg.content, cache_control: { type: "ephemeral" } }],
          };
        }
        return msg;
      })
    : messages;

  const payload = {
    model: cfg.model,
    messages: wireMessages,
    temperature: 0.2,
    stream: true,
  };
  if (tools && tools.length && !options.disableTools) {
    payload.tools = tools;
    payload.tool_choice = "auto";
  }
  const effort = String(cfg.effort || "").toLowerCase();
  if (baseUrl.includes("openrouter.ai") && effort && effort !== "auto") {
    payload.reasoning = effort === "off" ? { enabled: false } : { effort };
  }

  const reqStartAt = Date.now();
  let res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    ...(options.signal ? { signal: options.signal } : {}),
  }, options, callbacks.onRetry || null);

  // Safe fallback if a model/endpoint rejects cache_control array content or reasoning effort
  if (res.status === 400 && (usePromptCache || payload.reasoning)) {
    const errClone = await res.clone().text().catch(() => "");
    if (/cache_control|reasoning|effort|content.*string|multipart|array/i.test(errClone)) {
      const fallbackPayload = { ...payload, messages };
      delete fallbackPayload.reasoning;
      res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(fallbackPayload),
        ...(options.signal ? { signal: options.signal } : {}),
      }, options, callbacks.onRetry || null);
    }
  }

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
    throw new Error(res.status === 429 ? `HTTP 429 (band): ${detail} — /models dan boshqa modelni tanlang.` : `HTTP ${res.status}: ${detail}`);
  }

  const ct = String(res.headers.get("content-type") || "");
  if (!ct.includes("event-stream") || !res.body) {
    const json = await res.json();
    const m = json.choices?.[0]?.message || {};
    const r = m.reasoning_content || m.reasoning || "";
    const c = m.content || "";
    if (r && callbacks.onReasoning) callbacks.onReasoning(r);
    if (c && callbacks.onContent) callbacks.onContent(c);
    return { content: c, reasoning: r, tool_calls: m.tool_calls || [], usage: json.usage || null, finishReason: json.choices?.[0]?.finish_reason || null };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder("utf8");
  let sseBuf = "";
  let content = "";
  let reasoning = "";
  let usage = null;
  let finishReason = null;
  let inThinkTag = false;
  let firstTokenAt = 0;
  const markFirst = () => { if (!firstTokenAt) firstTokenAt = Date.now(); };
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
      const ch0 = chunk.choices?.[0];
      if (ch0?.finish_reason) finishReason = ch0.finish_reason;
      const delta = ch0?.delta;
      if (!delta) continue;
      const rChunk = delta.reasoning_content || delta.reasoning || "";
      if (rChunk) {
        markFirst();
        reasoning += rChunk;
        if (callbacks.onReasoning) callbacks.onReasoning(rChunk);
      }
      if (delta.content) { markFirst(); emitContentChunk(delta.content); }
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

  const doneAt = Date.now();
  const ttftMs = firstTokenAt ? Math.max(1, firstTokenAt - reqStartAt) : Math.max(1, doneAt - reqStartAt);
  const decodeMs = firstTokenAt ? Math.max(1, doneAt - firstTokenAt) : Math.max(1, doneAt - reqStartAt);
  return {
    content,
    reasoning,
    tool_calls: [...toolMap.values()],
    usage,
    ttftMs,
    decodeMs,
    finishReason,
  };
}

export async function probeOllama(timeoutMs = 700) {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) return { online: false, models: [] };
    const json = await res.json();
    const models = Array.isArray(json.models) ? json.models.map((m) => m.name || m.model).filter(Boolean) : [];
    return { online: true, models };
  } catch {
    return { online: false, models: [] };
  }
}
