import fs from "node:fs";
import path from "node:path";
import { ffmpeg, type FfmpegEnv, type ProbeResult, AUDIO_ENC } from "./ffmpeg.js";
import { buildAss, type Caption, type TextOverlay, type SubtitleStyle, type Word } from "./subtitles.js";

export type Zoom = "none" | "in" | "out" | "punch";
export type Layout = "fill" | "fit_blur";

export interface SceneInput {
  /** Time range in the base recording (its audio always plays). */
  start: number;
  end: number;
  layout?: Layout;
  zoom?: Zoom;
  /** Optional b-roll shown instead of the base picture (image or video file). */
  overlay?: { file: string; kind: "image" | "video"; info?: ProbeResult; offset?: number };
}

export interface ReelSpec {
  width: number;
  height: number;
  fps?: number;
  base: { file: string; info: ProbeResult };
  scenes: SceneInput[];
  /** Word timings of the base recording (base timeline); remapped automatically to the reel. */
  words?: Word[];
  captionStyle?: SubtitleStyle;
  captions?: boolean;
  /** Text overlays expressed in the final reel timeline (seconds). */
  overlays?: TextOverlay[];
  music?: { file: string; volume?: number };
  fadeIn?: number;
  fadeOut?: number;
  background?: string;
}

export interface ReelPlanResult {
  duration: number;
  captions: Caption[];
  ass: string;
}

const even = (n: number) => Math.round(n / 2) * 2;

function zoomFilter(zoom: Zoom, W: number, H: number, d: number): string {
  // Scale a little above the frame then crop the centre; `t` is the segment-local time.
  const z =
    zoom === "in" ? `(1+0.10*t/${d.toFixed(3)})` :
    zoom === "out" ? `(1.10-0.10*t/${d.toFixed(3)})` :
    zoom === "punch" ? "1.14" : "";
  if (!z) return "";
  return `,scale=w='trunc(${W}*${z}/2)*2':h='trunc(${H}*${z}/2)*2':eval=frame,crop=${W}:${H}`;
}

function frameFilter(layout: Layout, W: number, H: number, fps: number): string {
  if (layout === "fit_blur") {
    return (
      `split=2[bg][fg];` +
      `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,eq=brightness=-0.08[bgb];` +
      `[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fgs];` +
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,fps=${fps},setsar=1,format=yuv420p`
    );
  }
  return `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},setsar=1,format=yuv420p`;
}

/** Remap base-timeline words to the reel timeline, dropping words that were cut out. */
export function remapWords(words: Word[], scenes: SceneInput[]): Word[] {
  const out: Word[] = [];
  let offset = 0;
  const offsets = scenes.map((s) => {
    const o = offset;
    offset += s.end - s.start;
    return o;
  });
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const i = scenes.findIndex((s) => mid >= s.start && mid <= s.end);
    if (i < 0) continue;
    const s = scenes[i];
    out.push({
      text: w.text,
      start: offsets[i] + Math.max(0, w.start - s.start),
      end: offsets[i] + Math.min(s.end - s.start, w.end - s.start),
    });
  }
  return out;
}

export function normalizeScenes(spec: ReelSpec): SceneInput[] {
  const dur = spec.base.info.duration;
  const scenes = (spec.scenes?.length ? spec.scenes : [{ start: 0, end: dur }])
    .map((s) => ({ ...s, start: Math.max(0, s.start), end: Math.min(dur, s.end) }))
    .filter((s) => s.end - s.start >= 0.2);
  if (!scenes.length) throw new Error("No valid scenes (check start/end against the recording duration).");
  return scenes;
}

export async function renderReel(
  env: FfmpegEnv & { fontsDir: string },
  spec: ReelSpec,
  workDir: string,
  output: string,
  onProgress?: (p: number) => void,
  buildCaptionsFn?: (words: Word[], style?: SubtitleStyle) => Caption[],
): Promise<ReelPlanResult> {
  const W = even(spec.width), H = even(spec.height), fps = spec.fps ?? 30;
  const scenes = normalizeScenes(spec);
  const total = scenes.reduce((s, x) => s + (x.end - x.start), 0);
  fs.mkdirSync(workDir, { recursive: true });

  // 1) Each scene → an intermediate high-quality video-only segment.
  const segFiles: string[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const d = s.end - s.start;
    const seg = path.join(workDir, `seg_${String(i).padStart(3, "0")}.mp4`);
    const vf = frameFilter(s.layout ?? "fill", W, H, fps) + zoomFilter(s.zoom ?? "none", W, H, d);
    let input: string[];
    if (s.overlay?.kind === "image") {
      input = ["-loop", "1", "-framerate", String(fps), "-t", d.toFixed(3), "-i", s.overlay.file];
    } else if (s.overlay?.kind === "video") {
      input = ["-stream_loop", "-1", "-ss", String(s.overlay.offset ?? 0), "-t", d.toFixed(3), "-i", s.overlay.file];
    } else if (spec.base.info.hasVideo) {
      input = ["-ss", s.start.toFixed(3), "-t", d.toFixed(3), "-i", spec.base.file];
    } else {
      const bg = (spec.background ?? "#0B0B14").replace("#", "0x");
      input = ["-f", "lavfi", "-t", d.toFixed(3), "-i", `color=c=${bg}:s=${W}x${H}:r=${fps}`];
    }
    await ffmpeg(env, [
      ...input, "-an", "-filter_complex", `[0:v]${vf}[v]`, "-map", "[v]", "-t", d.toFixed(3),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-r", String(fps), seg,
    ], d, (p) => onProgress?.(0.6 * ((i + p) / scenes.length)));
    segFiles.push(seg);
  }

  // 2) Join the picture.
  const list = path.join(workDir, "segments.txt");
  fs.writeFileSync(list, segFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
  const videoOnly = path.join(workDir, "video.mp4");
  await ffmpeg(env, ["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", videoOnly]);

  // 3) Captions + text overlays as one ASS file.
  let captions: Caption[] = [];
  if (spec.captions !== false && spec.words?.length && buildCaptionsFn) {
    captions = buildCaptionsFn(remapWords(spec.words, scenes), spec.captionStyle);
  }
  const ass = buildAss(W, H, captions, spec.overlays ?? [], spec.captionStyle);
  const assFile = path.join(workDir, "captions.ass");
  fs.writeFileSync(assFile, ass);

  // 4) Final encode: picture + base audio cut to the scenes (+ optional music) + burnt captions + fades.
  const fadeIn = spec.fadeIn ?? 0.25, fadeOut = spec.fadeOut ?? 0.4;
  const parts: string[] = [];
  const inputs = ["-i", videoOnly];
  let audioLabel = "";
  if (spec.base.info.hasAudio) {
    inputs.push("-i", spec.base.file);
    scenes.forEach((s, i) =>
      parts.push(`[1:a]atrim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`),
    );
    parts.push(`${scenes.map((_, i) => `[a${i}]`).join("")}concat=n=${scenes.length}:v=0:a=1[voice]`);
    audioLabel = "[voice]";
  }
  if (spec.music) {
    const idx = inputs.filter((x) => x === "-i").length;
    inputs.push("-stream_loop", "-1", "-i", spec.music.file);
    parts.push(`[${idx}:a]volume=${spec.music.volume ?? 0.12},atrim=0:${total.toFixed(3)}[music]`);
    if (audioLabel) {
      parts.push(`${audioLabel}[music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]`);
      audioLabel = "[mix]";
    } else audioLabel = "[music]";
  }
  if (audioLabel) {
    parts.push(
      `${audioLabel}afade=t=in:d=${fadeIn}:st=0,afade=t=out:d=${fadeOut}:st=${Math.max(0, total - fadeOut).toFixed(3)}[aout]`,
    );
  }
  const assEsc = assFile.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const fontsEsc = env.fontsDir.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  parts.push(
    `[0:v]ass='${assEsc}':fontsdir='${fontsEsc}',fade=t=in:d=${fadeIn}:st=0,fade=t=out:d=${fadeOut}:st=${Math.max(0, total - fadeOut).toFixed(3)}[vout]`,
  );
  const script = path.join(workDir, "final.filter");
  fs.writeFileSync(script, parts.join(";\n"));
  await ffmpeg(env, [
    ...inputs, "-filter_complex_script", script, "-map", "[vout]", ...(audioLabel ? ["-map", "[aout]"] : []),
    "-c:v", "libx264", "-preset", H > 2000 ? "medium" : "slow", "-crf", "18", "-profile:v", "high",
    "-pix_fmt", "yuv420p", "-r", String(fps), "-movflags", "+faststart",
    ...(audioLabel ? AUDIO_ENC : []), "-t", total.toFixed(3), output,
  ], total, (p) => onProgress?.(0.6 + 0.4 * p));

  return { duration: total, captions, ass };
}
