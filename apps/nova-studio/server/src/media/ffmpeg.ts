import { spawn } from "node:child_process";
import fs from "node:fs";

export interface FfmpegEnv {
  ffmpegPath: string;
  ffprobePath: string;
}

export interface ProbeResult {
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  width?: number;
  height?: number;
  fps?: number;
  sampleRate?: number;
  channels?: number;
}

export function run(
  bin: string,
  args: string[],
  opts: { onStdout?: (s: string) => void; timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = opts.timeoutMs ? setTimeout(() => p.kill("SIGKILL"), opts.timeoutMs) : undefined;
    p.stdout.on("data", (d) => {
      const s = d.toString();
      if (stdout.length < 4_000_000) stdout += s;
      opts.onStdout?.(s);
    });
    p.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000);
    });
    p.on("error", reject);
    p.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${bin} exited with ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

export async function probe(env: FfmpegEnv, file: string): Promise<ProbeResult> {
  const { stdout } = await run(env.ffprobePath, [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", file,
  ]);
  const j = JSON.parse(stdout);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
  const a = (j.streams ?? []).find((s: any) => s.codec_type === "audio");
  let width = v?.width as number | undefined;
  let height = v?.height as number | undefined;
  // iPhone footage is often stored landscape with a rotation flag; ffmpeg auto-rotates on decode.
  const rot = Number(
    v?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0,
  );
  if (width && height && Math.abs(rot) % 180 === 90) [width, height] = [height, width];
  let fps: number | undefined;
  if (v?.avg_frame_rate && v.avg_frame_rate !== "0/0") {
    const [n, d] = String(v.avg_frame_rate).split("/").map(Number);
    if (d) fps = n / d;
  }
  return {
    duration: Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0),
    hasVideo: !!v,
    hasAudio: !!a,
    width,
    height,
    fps,
    sampleRate: a ? Number(a.sample_rate) : undefined,
    channels: a?.channels,
  };
}

/** Run ffmpeg and report progress in [0,1] based on the expected output duration. */
export async function ffmpeg(
  env: FfmpegEnv,
  args: string[],
  expectedDuration?: number,
  onProgress?: (p: number) => void,
) {
  const full = ["-hide_banner", "-y", "-nostdin", "-progress", "pipe:1", "-nostats", ...args];
  return run(env.ffmpegPath, full, {
    onStdout: (s) => {
      if (!onProgress || !expectedDuration) return;
      const m = s.match(/out_time_us=(\d+)/g);
      if (!m) return;
      const us = Number(m[m.length - 1].split("=")[1]);
      onProgress(Math.max(0, Math.min(1, us / 1e6 / expectedDuration)));
    },
  });
}

export interface Interval {
  start: number;
  end: number;
}

export async function detectSilences(
  env: FfmpegEnv,
  file: string,
  noiseDb = -35,
  minSilence = 0.45,
): Promise<Interval[]> {
  const { stderr } = await run(env.ffmpegPath, [
    "-hide_banner", "-nostdin", "-i", file, "-vn",
    "-af", `silencedetect=noise=${noiseDb}dB:d=${minSilence}`, "-f", "null", "-",
  ]);
  const out: Interval[] = [];
  let start: number | null = null;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end: ([\d.]+)/);
    if (e && start !== null) {
      out.push({ start, end: Number(e[1]) });
      start = null;
    }
  }
  if (start !== null) out.push({ start, end: Number.POSITIVE_INFINITY });
  return out;
}

/** Turn detected silences into the intervals to keep, leaving a little breathing room. */
export function keepIntervals(silences: Interval[], duration: number, pad = 0.12, minKeep = 0.2): Interval[] {
  const keep: Interval[] = [];
  let cursor = 0;
  for (const s of silences) {
    const end = Math.min(duration, s.start + pad);
    if (end - cursor >= minKeep) keep.push({ start: cursor, end });
    cursor = Math.max(cursor, Math.min(duration, s.end - pad));
  }
  if (duration - cursor >= minKeep) keep.push({ start: cursor, end: duration });
  return keep.map((k) => ({ start: round3(k.start), end: round3(k.end) }));
}

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Maps a time in the original media to the time in the cut media (or null if it was removed). */
export function mapTime(t: number, keep: Interval[]): number | null {
  let acc = 0;
  for (const k of keep) {
    if (t < k.start) return null;
    if (t <= k.end) return round3(acc + (t - k.start));
    acc += k.end - k.start;
  }
  return null;
}

export const VIDEO_ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
export const AUDIO_ENC = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"];

export async function cutToIntervals(
  env: FfmpegEnv,
  input: string,
  output: string,
  keep: Interval[],
  info: ProbeResult,
  scriptFile: string,
  onProgress?: (p: number) => void,
) {
  if (keep.length === 0) throw new Error("Nothing left after silence removal — try a lower noise threshold.");
  const parts: string[] = [];
  const labels: string[] = [];
  keep.forEach((k, i) => {
    if (info.hasVideo) {
      parts.push(`[0:v]trim=start=${k.start}:end=${k.end},setpts=PTS-STARTPTS[v${i}]`);
      labels.push(`[v${i}]`);
    }
    if (info.hasAudio) {
      parts.push(`[0:a]atrim=start=${k.start}:end=${k.end},asetpts=PTS-STARTPTS[a${i}]`);
      labels.push(`[a${i}]`);
    }
  });
  const v = info.hasVideo ? 1 : 0;
  const a = info.hasAudio ? 1 : 0;
  parts.push(`${labels.join("")}concat=n=${keep.length}:v=${v}:a=${a}${v ? "[vout]" : ""}${a ? "[aout]" : ""}`);
  fs.writeFileSync(scriptFile, parts.join(";\n"));
  const total = keep.reduce((s, k) => s + (k.end - k.start), 0);
  const maps = [...(v ? ["-map", "[vout]"] : []), ...(a ? ["-map", "[aout]"] : [])];
  const isWav = output.endsWith(".wav");
  const enc = [
    ...(v ? VIDEO_ENC : []),
    ...(a ? (isWav ? ["-c:a", "pcm_s24le", "-ar", "48000"] : AUDIO_ENC) : []),
  ];
  await ffmpeg(env, ["-i", input, "-filter_complex_script", scriptFile, ...maps, ...enc, output], total, onProgress);
  return total;
}

/** Voice clean-up chain: rumble filter, gentle denoise, compression and -14 LUFS loudness for reels. */
export const ENHANCE_CHAIN =
  "highpass=f=80,lowpass=f=14000,afftdn=nf=-25:tn=1,acompressor=threshold=-20dB:ratio=3:attack=5:release=80:makeup=2,loudnorm=I=-14:TP=-1.5:LRA=11";

export async function enhanceAudio(
  env: FfmpegEnv,
  input: string,
  output: string,
  info: ProbeResult,
  onProgress?: (p: number) => void,
) {
  const isWav = output.endsWith(".wav");
  const args = ["-i", input, "-af", ENHANCE_CHAIN];
  if (info.hasVideo && !isWav) args.push("-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy");
  else args.push("-vn");
  args.push(...(isWav ? ["-c:a", "pcm_s24le", "-ar", "48000"] : AUDIO_ENC), output);
  await ffmpeg(env, args, info.duration, onProgress);
}
