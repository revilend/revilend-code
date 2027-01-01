// Responsive TrueColor terminal UI helpers built for narrow Android Termux screens.

import { execFile } from "node:child_process";
import { RST, BOLD, DIM, THEMES } from "./themes.js";

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function useColor() {
  return process.stdout.isTTY && !process.env.NO_COLOR;
}

export function paint(text, code) {
  return useColor() ? `${code}${text}${RST}` : String(text);
}

export function termWidth() {
  const cols = process.stdout.columns || Number(process.env.COLUMNS) || 50;
  // Leave 1-col safety margin so Termux never hard-wraps box borders
  return Math.max(36, Math.min(cols - 1, 78));
}

export function visLen(s) {
  return String(s).replace(ANSI_RE, "").length;
}

export function truncate(s, maxLen) {
  const str = String(s || "");
  if (maxLen <= 1) return str.slice(0, Math.max(0, maxLen));
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 1) + "…";
}

export function wrapPlain(text, maxWidth) {
  const str = String(text ?? "");
  if (str.length <= maxWidth) return [str];
  const words = str.split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      if (w.length <= maxWidth) {
        cur = w;
      } else {
        for (let i = 0; i < w.length; i += maxWidth) {
          lines.push(w.slice(i, i + maxWidth));
        }
      }
    } else if (cur.length + 1 + w.length <= maxWidth) {
      cur += " " + w;
    } else {
      lines.push(cur);
      if (w.length <= maxWidth) {
        cur = w;
      } else {
        for (let i = 0; i < w.length; i += maxWidth) {
          const part = w.slice(i, i + maxWidth);
          if (i + maxWidth < w.length) lines.push(part);
          else cur = part;
        }
      }
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

export function card(title, lines, theme, accentOverride) {
  const w = termWidth();
  const inner = w - 4;
  const edge = accentOverride || theme.border;
  const t = truncate(title, Math.max(6, inner - 2));
  const fill = Math.max(0, w - 4 - t.length - 1);

  console.log(
    paint("╭─ ", edge) +
      paint(t, BOLD + theme.text) +
      paint(" " + "─".repeat(fill) + "╮", edge)
  );
  for (const item of lines) {
    // Support { text, style } objects for guaranteed ANSI-safe word wrapping
    if (item && typeof item === "object" && "text" in item) {
      const wrapped = wrapPlain(item.text, inner);
      for (const chunk of wrapped) {
        const pad = Math.max(0, inner - chunk.length);
        console.log(
          paint("│ ", edge) +
            paint(chunk, item.style || theme.text) +
            " ".repeat(pad) +
            paint(" │", edge)
        );
      }
      continue;
    }
    const raw = String(item);
    const pad = Math.max(0, inner - visLen(raw));
    // If a pre-styled line somehow exceeds inner width, strip & wrap safely
    if (visLen(raw) > inner) {
      const plain = raw.replace(ANSI_RE, "");
      for (const chunk of wrapPlain(plain, inner)) {
        const p2 = Math.max(0, inner - chunk.length);
        console.log(paint("│ ", edge) + paint(chunk, theme.text) + " ".repeat(p2) + paint(" │", edge));
      }
    } else {
      console.log(paint("│ ", edge) + raw + " ".repeat(pad) + paint(" │", edge));
    }
  }
  console.log(paint("╰" + "─".repeat(w - 2) + "╯", edge));
}

export function renderBanner(cfg, rootName, branch, planMode, theme, version) {
  const w = termWidth();
  const modePill = planMode
    ? paint("◆ PLAN", theme.pillPlan + BOLD)
    : paint("● AGENT", theme.pillAgent + BOLD);

  console.log("");
  console.log(
    paint(" ╭───╮ ", theme.primary + BOLD) +
      paint("revilend-code", theme.text + BOLD) +
      paint(` v${version}`, theme.sub)
  );
  console.log(
    paint(" │RC │ ", theme.primarySoft + BOLD) +
      paint("AI coding agent · Termux", DIM + theme.sub)
  );
  console.log(paint(" ╰───╯ ", theme.border));

  const prov = cfg.provider || "openrouter";
  const inner = w - 4;
  // Row 1: pill + provider · model (strictly clipped to inner)
  const pillPlainLen = planMode ? 6 : 7;
  const fixedLen = pillPlainLen + 2 + prov.length + 3;
  const modelAvail = Math.max(8, inner - fixedLen);
  const modelShort = truncate(cfg.model || "", modelAvail);

  const dirShort = truncate(rootName || ".", Math.max(10, inner - 18));
  const row2Parts = [`${paint("dir", theme.sub)} ${paint(dirShort, theme.text)}`];
  if (branch) row2Parts.push(`${paint("git", theme.sub)} ${paint(branch, theme.ok)}`);
  row2Parts.push(`${paint("ui", theme.sub)} ${paint(theme.name, theme.primarySoft)}`);

  const lines = [
    `${modePill}  ${paint(prov, theme.accent)} ${paint("·", theme.border)} ${paint(modelShort, theme.text)}`,
    row2Parts.join("  "),
    { text: "/help · /theme · /plan · /serve", style: DIM + theme.sub },
  ];
  card("workspace", lines, theme);
}

export function renderThemeGallery(activeName) {
  const inner = termWidth() - 4;
  const lines = Object.values(THEMES).map((t) => {
    const mark = t.name === activeName ? paint("●", t.primary + BOLD) : paint("○", t.border);
    const swatch =
      paint("██", t.primary) + paint("██", t.primarySoft) + paint("██", t.accent);
    const namePad = t.name.padEnd(7, " ");
    const descMax = Math.max(6, inner - 17);
    return `${mark} ${paint(namePad, BOLD + t.text)} ${swatch} ${paint(truncate(t.desc, descMax), t.sub)}`;
  });
  card("themes  (/theme <nomi>)", lines, THEMES[activeName] || THEMES.amber);
}

export function startSpinner(label, theme) {
  if (!process.stdout.isTTY) {
    return () => {};
  }
  const t0 = Date.now();
  let i = 0;
  const timer = setInterval(() => {
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    const frame = SPINNER[i % SPINNER.length];
    process.stdout.write(
      `\r  ${paint(frame, theme.primary)} ${paint(label, theme.sub)} ${paint(`${sec}s`, theme.border)}   `
    );
    i++;
  }, 80);
  return () => {
    clearInterval(timer);
    process.stdout.write("\r" + " ".repeat(44) + "\r");
  };
}

export function formatDiffLines(oldStr, newStr, theme, maxLines = 40) {
  const w = termWidth() - 6;
  const oldLines = oldStr.split(/\r?\n/);
  const newLines = newStr.split(/\r?\n/);
  const out = [];
  const max = Math.max(oldLines.length, newLines.length);

  for (let i = 0; i < max && out.length < maxLines; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) {
      if (i < 2 || (i > 0 && oldLines[i - 1] !== newLines[i - 1])) {
        out.push(paint(truncate(`  ${o ?? ""}`, w), DIM + theme.sub));
      }
      continue;
    }
    if (o !== undefined) {
      out.push(paint(truncate(`- ${o}`, w), theme.diffDel));
    }
    if (n !== undefined) {
      out.push(paint(truncate(`+ ${n}`, w), theme.diffAdd));
    }
  }
  if (out.length === 0) out.push(paint("(o'zgarish yo'q)", DIM + theme.sub));
  if (max > maxLines) out.push(paint(`... (+${max - maxLines} qator)`, theme.sub));
  return out;
}

export function notifyDone(title, body) {
  const safeBody = String(body || "").slice(0, 80);
  try {
    if (process.platform === "darwin") {
      const esc = (s) => String(s).replace(/["\\]/g, " ");
      execFile("osascript", ["-e", `display notification "${esc(safeBody)}" with title "${esc(title)}"`], () => {});
    } else if (process.platform !== "win32") {
      if (process.env.TERMUX_VERSION) {
        execFile("termux-notification", ["--title", title, "--content", safeBody], () => {});
      } else {
        execFile("notify-send", [title, safeBody], () => {});
      }
    }
  } catch {}
}
