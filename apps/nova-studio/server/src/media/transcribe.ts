import fs from "node:fs";
import path from "node:path";
import { run, ffmpeg, detectSilences, keepIntervals, type FfmpegEnv, type Interval } from "./ffmpeg.js";
import type { Word } from "./subtitles.js";

export interface TranscriptResult {
  language: string;
  text: string;
  words: Word[];
  source: "whisper" | "script-alignment";
}

export interface WhisperEnv extends FfmpegEnv {
  whisperBin: string;
  whisperModel: string;
  whisperThreads: number;
}

export function whisperAvailable(env: WhisperEnv): boolean {
  if (!fs.existsSync(env.whisperModel)) return false;
  if (path.isAbsolute(env.whisperBin)) return fs.existsSync(env.whisperBin);
  return (process.env.PATH ?? "").split(path.delimiter).some((d) => fs.existsSync(path.join(d, env.whisperBin)));
}

/** Speech-to-text with word timings using whisper.cpp (runs locally on the server, no API key). */
export async function transcribeWithWhisper(
  env: WhisperEnv,
  input: string,
  workDir: string,
  language = "ar",
  prompt?: string,
): Promise<TranscriptResult> {
  const wav = path.join(workDir, "speech16k.wav");
  await ffmpeg(env, ["-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
  const outBase = path.join(workDir, "whisper");
  const args = [
    "-m", env.whisperModel, "-f", wav, "-l", language, "-t", String(env.whisperThreads),
    "-ml", "1", "-sow", "-oj", "-of", outBase, "-np",
  ];
  // The script text helps whisper with names and vocabulary.
  if (prompt) args.push("--prompt", prompt.slice(0, 800));
  await run(env.whisperBin, args, { timeoutMs: 60 * 60 * 1000 });
  const j = JSON.parse(fs.readFileSync(outBase + ".json", "utf8"));
  return parseWhisperJson(j, language);
}

export function parseWhisperJson(j: any, language: string): TranscriptResult {
  const words: Word[] = [];
  for (const seg of j.transcription ?? []) {
    const text = String(seg.text ?? "").trim();
    if (!text || /^\[.*\]$/.test(text)) continue;
    const start = Number(seg.offsets?.from ?? 0) / 1000;
    const end = Number(seg.offsets?.to ?? 0) / 1000;
    // whisper.cpp sometimes glues punctuation to its own token: attach it to the previous word.
    if (/^[\p{P}]+$/u.test(text) && words.length) {
      words[words.length - 1].text += text;
      words[words.length - 1].end = Math.max(words[words.length - 1].end, end);
      continue;
    }
    for (const part of text.split(/\s+/)) words.push({ start, end, text: part });
  }
  return { language, text: words.map((w) => w.text).join(" "), words, source: "whisper" };
}

/**
 * Fallback when no speech model is installed: the script is known, so spread its words over the
 * detected speech regions (weighted by word length). Good enough for subtitles of a read script.
 */
export function alignScript(script: string, speech: Interval[], language = "ar"): TranscriptResult {
  const tokens = script.split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const totalSpeech = speech.reduce((s, i) => s + (i.end - i.start), 0);
  const weights = tokens.map((t) => Math.max(2, t.replace(/[ً-ْ]/g, "").length) + 1);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const words: Word[] = [];
  let si = 0;
  let pos = speech[0]?.start ?? 0;
  tokens.forEach((t, i) => {
    let dur = (weights[i] / totalWeight) * totalSpeech;
    const start = pos;
    while (si < speech.length && dur > 1e-6) {
      const room = speech[si].end - pos;
      if (dur <= room) {
        pos += dur;
        dur = 0;
      } else {
        dur -= room;
        si++;
        pos = speech[si]?.start ?? pos;
      }
    }
    words.push({ start: Math.round(start * 1000) / 1000, end: Math.round(pos * 1000) / 1000, text: t });
  });
  return { language, text: tokens.join(" "), words, source: "script-alignment" };
}

export async function speechIntervals(env: FfmpegEnv, file: string, duration: number): Promise<Interval[]> {
  const silences = await detectSilences(env, file, -38, 0.3);
  return keepIntervals(silences, duration, 0, 0.1);
}
