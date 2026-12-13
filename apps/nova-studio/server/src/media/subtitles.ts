/**
 * Arabic subtitles in ASS format (rendered by libass, which shapes Arabic and handles RTL correctly).
 * Captions are built from word-level timings and can highlight the word being spoken.
 */

export interface Word {
  start: number;
  end: number;
  text: string;
}

export interface Caption {
  start: number;
  end: number;
  words: Word[];
}

export interface TextOverlay {
  text: string;
  start: number;
  end: number;
  position?: "top" | "center" | "bottom";
  style?: "title" | "badge" | "plain";
}

export interface SubtitleStyle {
  fontName?: string;
  /** Font size as a fraction of the video height. */
  sizeRatio?: number;
  maxWords?: number;
  maxSeconds?: number;
  highlightWords?: boolean;
  /** Distance of the captions from the bottom as a fraction of the height. */
  bottomRatio?: number;
  textColor?: string;
  highlightColor?: string;
}

const DEFAULTS: Required<SubtitleStyle> = {
  fontName: "IBM Plex Sans Arabic",
  sizeRatio: 0.042,
  maxWords: 4,
  maxSeconds: 2.2,
  highlightWords: true,
  bottomRatio: 0.2,
  textColor: "#F8FAFC",
  highlightColor: "#A78BFA",
};

/** #RRGGBB → ASS &HAABBGGRR */
export function assColor(hex: string, alpha = 0): string {
  const h = hex.replace("#", "");
  const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6);
  return `&H${alpha.toString(16).padStart(2, "0").toUpperCase()}${b}${g}${r}`.toUpperCase();
}

export function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

export function escapeAss(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\r?\n/g, "\\N");
}

const isRtl = (s: string) => /[֐-ࣿיִ-﷿ﹰ-﻿]/u.test(s);

const BREAK_AFTER =/[.!?؟،,؛:…]$/u;

export function buildCaptions(words: Word[], style: SubtitleStyle = {}): Caption[] {
  const s = { ...DEFAULTS, ...style };
  const out: Caption[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) out.push({ start: cur[0].start, end: cur[cur.length - 1].end, words: cur });
    cur = [];
  };
  for (const w of words) {
    const text = w.text.trim();
    if (!text) continue;
    if (cur.length) {
      const gap = w.start - cur[cur.length - 1].end;
      const span = w.end - cur[0].start;
      if (cur.length >= s.maxWords || span > s.maxSeconds || gap > 0.6) flush();
    }
    cur.push({ ...w, text });
    if (BREAK_AFTER.test(text)) flush();
  }
  flush();
  // Keep each caption on screen until the next one starts (small gaps feel jumpy).
  for (let i = 0; i < out.length - 1; i++) {
    const gap = out[i + 1].start - out[i].end;
    if (gap > 0 && gap < 0.35) out[i].end = out[i + 1].start;
  }
  return out;
}

export function buildAss(
  width: number,
  height: number,
  captions: Caption[],
  overlays: TextOverlay[] = [],
  style: SubtitleStyle = {},
): string {
  const s = { ...DEFAULTS, ...style };
  const size = Math.round(height * s.sizeRatio);
  const titleSize = Math.round(height * 0.05);
  const marginV = Math.round(height * s.bottomRatio);
  const outline = Math.max(2, Math.round(size * 0.08));
  const text = assColor(s.textColor);
  const hl = assColor(s.highlightColor);
  const black = assColor("#0B0B14", 0x40);
  const purple = assColor("#8B5CF6", 0x10);

  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${s.fontName},${size},${text},${hl},${black},${black},-1,0,0,0,100,100,0,0,1,${outline},${Math.round(outline / 2)},2,${Math.round(width * 0.08)},${Math.round(width * 0.08)},${marginV},178`,
    `Style: Title,${s.fontName},${titleSize},${text},${text},${purple},${purple},-1,0,0,0,100,100,0,0,3,${Math.round(titleSize * 0.35)},0,8,${Math.round(width * 0.07)},${Math.round(width * 0.07)},${Math.round(height * 0.11)},178`,
    `Style: Center,${s.fontName},${titleSize},${text},${text},${black},${black},-1,0,0,0,100,100,0,0,1,${outline},${outline},5,${Math.round(width * 0.07)},${Math.round(width * 0.07)},0,178`,
    `Style: Badge,${s.fontName},${Math.round(titleSize * 0.7)},${assColor("#0B0B14")},${text},${assColor("#A78BFA")},${assColor("#A78BFA")},-1,0,0,0,100,100,0,0,3,${Math.round(titleSize * 0.25)},0,8,${Math.round(width * 0.07)},${Math.round(width * 0.07)},${Math.round(height * 0.06)},178`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  for (const c of captions) {
    if (!s.highlightWords || c.words.length < 2) {
      lines.push(`Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Caption,,0,0,0,,${escapeAss(c.words.map((w) => w.text).join(" "))}`);
      continue;
    }
    c.words.forEach((w, i) => {
      const start = i === 0 ? c.start : w.start;
      const end = i === c.words.length - 1 ? c.end : c.words[i + 1].start;
      if (end <= start) return;
      // libass (like VSFilter) starts a new bidi paragraph at every colour change and lays paragraphs
      // out left-to-right, so for RTL text the segments must be emitted in reverse order.
      const ws = c.words.map((x) => escapeAss(x.text));
      const segs: string[] = [];
      if (i > 0) segs.push(`{\\c${text}}${ws.slice(0, i).join(" ")}`);
      segs.push(`{\\c${hl}}${ws[i]}`);
      if (i < ws.length - 1) segs.push(`{\\c${text}}${ws.slice(i + 1).join(" ")}`);
      const t = `{\\q2}${(isRtl(c.words.map((x) => x.text).join(" ")) ? segs.reverse() : segs).join(" ")}`;
      lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,${t}`);
    });
  }

  for (const o of overlays) {
    const styleName =
      o.style === "badge" ? "Badge" : o.position === "center" ? "Center" : o.position === "bottom" ? "Caption" : "Title";
    const fade = "{\\fad(180,180)}";
    lines.push(`Dialogue: 1,${assTime(o.start)},${assTime(o.end)},${styleName},,0,0,0,,${fade}${escapeAss(o.text)}`);
  }
  return lines.join("\n") + "\n";
}

/** Plain SRT (for platforms that accept a separate caption file). */
export function buildSrt(captions: Caption[]): string {
  const ts = (t: number) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000), x = ms % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(x).padStart(3, "0")}`;
  };
  return captions
    .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.words.map((w) => w.text).join(" ")}\n`)
    .join("\n");
}
