import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DB, now, newId, parseJson, countWords, estimateSeconds, type Row } from "./db.js";
import { Storage, mimeFor } from "./storage.js";
import type { Config } from "./config.js";
import {
  probe, detectSilences, keepIntervals, cutToIntervals, enhanceAudio, mapTime, type ProbeResult, type Interval,
} from "./media/ffmpeg.js";
import { buildCaptions, buildAss, buildSrt, type Word, type SubtitleStyle, type TextOverlay } from "./media/subtitles.js";
import { transcribeWithWhisper, whisperAvailable, alignScript, speechIntervals } from "./media/transcribe.js";
import { renderReel, type Layout, type Zoom } from "./media/compose.js";

export class NotFound extends Error {
  status = 404;
}
export class BadRequest extends Error {
  status = 400;
}

export const PROJECT_STATUSES = ["draft", "scripting", "recording", "editing", "review", "published", "archived"] as const;

export function scriptView(r: Row) {
  return {
    id: r.id,
    project_id: r.project_id,
    title: r.title,
    body: r.body,
    notes: r.notes,
    target_duration: r.target_duration,
    word_count: countWords(r.body),
    estimated_seconds: estimateSeconds(r.body),
    source: r.source,
    status: r.status,
    version: r.version,
    created_at: r.created_at,
    updated_at: r.updated_at,
    deleted: !!r.deleted_at,
  };
}

export function recordingView(r: Row) {
  return {
    id: r.id,
    script_id: r.script_id,
    project_id: r.project_id,
    take_number: r.take_number,
    kind: r.kind,
    format: r.format,
    size_bytes: r.size,
    duration_seconds: r.duration,
    width: r.width,
    height: r.height,
    approved: !!r.approved,
    status: r.status,
    sha256: r.sha256,
    meta: parseJson(r.meta, {}),
    created_at: r.created_at,
  };
}

export function assetView(r: Row) {
  return {
    id: r.id,
    project_id: r.project_id,
    kind: r.kind,
    label: r.label,
    source_recording_id: r.source_recording_id,
    source_asset_id: r.source_asset_id,
    mime: r.mime,
    size_bytes: r.size,
    duration_seconds: r.duration,
    width: r.width,
    height: r.height,
    meta: parseJson(r.meta, {}),
    created_at: r.created_at,
  };
}

export interface Media {
  id: string;
  type: "recording" | "asset";
  file: string;
  info: ProbeResult;
  projectId: string | null;
  scriptId: string | null;
  row: Row;
}

type JobHandler = (input: any, ctx: JobContext) => Promise<any>;
interface JobContext {
  jobId: string;
  workDir: string;
  progress: (p: number) => void;
}

export class Studio {
  private running = 0;
  private handlers: Record<string, JobHandler> = {};
  private idle: Array<() => void> = [];

  constructor(readonly db: DB, readonly storage: Storage, readonly cfg: Config) {
    // Jobs interrupted by a restart are re-queued.
    db.run("UPDATE jobs SET status='queued', progress=0 WHERE status='running'");
    this.handlers = {
      remove_silence: (i, c) => this.jobRemoveSilence(i, c),
      enhance_audio: (i, c) => this.jobEnhance(i, c),
      transcribe: (i, c) => this.jobTranscribe(i, c),
      generate_subtitles: (i, c) => this.jobSubtitles(i, c),
      import_asset: (i, c) => this.jobImport(i, c),
      compose_reel: (i, c) => this.jobCompose(i, c),
    };
  }

  // ───────────────────────── projects ─────────────────────────
  createProject(title: string, description = "") {
    const id = newId(), t = now();
    this.db.run("INSERT INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      id, title, description, "draft", t, t);
    return this.getProject(id);
  }

  upsertProject(id: string, title: string, description = "", status?: string) {
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) throw new BadRequest("id must be a UUID");
    const t = now();
    const st = status && PROJECT_STATUSES.includes(status as any) ? status : undefined;
    if (this.db.get("SELECT 1 FROM projects WHERE id=?", id)) {
      this.db.run("UPDATE projects SET title=?, description=?, status=COALESCE(?, status), updated_at=? WHERE id=?", title, description, st ?? null, t, id);
    } else {
      this.db.run("INSERT INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?)", id, title, description, st ?? "draft", t, t);
    }
    return this.getProject(id);
  }

  getProject(id: string) {
    const p = this.db.get("SELECT * FROM projects WHERE id=?", id);
    if (!p) throw new NotFound(`Project ${id} not found`);
    const counts = this.db.get(
      `SELECT (SELECT COUNT(*) FROM scripts WHERE project_id=? AND deleted_at IS NULL) scripts,
              (SELECT COUNT(*) FROM recordings WHERE project_id=? AND status='ready') recordings,
              (SELECT COUNT(*) FROM reels WHERE project_id=?) reels`, id, id, id)!;
    return { ...p, script_count: counts.scripts, recording_count: counts.recordings, reel_count: counts.reels };
  }

  listProjects(status?: string) {
    const rows = status
      ? this.db.all("SELECT id FROM projects WHERE status=? ORDER BY updated_at DESC", status)
      : this.db.all("SELECT id FROM projects ORDER BY updated_at DESC");
    return rows.map((r) => this.getProject(r.id));
  }

  updateProjectStatus(id: string, status: string, note?: string) {
    if (!PROJECT_STATUSES.includes(status as any)) throw new BadRequest(`status must be one of ${PROJECT_STATUSES.join(", ")}`);
    this.getProject(id);
    const t = now();
    if (note !== undefined) this.db.run("UPDATE projects SET status=?, description=?, updated_at=? WHERE id=?", status, note, t, id);
    else this.db.run("UPDATE projects SET status=?, updated_at=? WHERE id=?", status, t, id);
    return this.getProject(id);
  }

  // ───────────────────────── scripts ─────────────────────────
  upsertScript(s: {
    id?: string; project_id?: string | null; title: string; body: string; notes?: string;
    target_duration?: number | null; source?: string; status?: string;
  }) {
    if (!s.title?.trim()) throw new BadRequest("title is required");
    if (!s.body?.trim()) throw new BadRequest("body is required");
    if (s.project_id) this.getProject(s.project_id);
    const t = now();
    const existing = s.id ? this.db.get("SELECT * FROM scripts WHERE id=?", s.id) : undefined;
    if (existing) {
      this.db.run(
        `UPDATE scripts SET project_id=?, title=?, body=?, notes=?, target_duration=?, status=?, version=version+1,
         updated_at=?, deleted_at=NULL WHERE id=?`,
        s.project_id ?? existing.project_id, s.title, s.body, s.notes ?? existing.notes,
        s.target_duration ?? existing.target_duration, s.status ?? existing.status, t, s.id);
      if (s.project_id) this.touchProject(s.project_id);
      return this.getScript(s.id!);
    }
    const id = s.id ?? newId();
    this.db.run(
      `INSERT INTO scripts (id,project_id,title,body,notes,target_duration,source,status,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,1,?,?)`,
      id, s.project_id ?? null, s.title, s.body, s.notes ?? "", s.target_duration ?? null,
      s.source ?? "app", s.status ?? "ready", t, t);
    if (s.project_id) this.touchProject(s.project_id, "scripting");
    return this.getScript(id);
  }

  updateScript(id: string, patch: { title?: string; body?: string; notes?: string; target_duration?: number | null; project_id?: string | null; status?: string }) {
    const cur = this.db.get("SELECT * FROM scripts WHERE id=? AND deleted_at IS NULL", id);
    if (!cur) throw new NotFound(`Script ${id} not found`);
    return this.upsertScript({
      id, title: patch.title ?? cur.title, body: patch.body ?? cur.body, notes: patch.notes ?? cur.notes,
      target_duration: patch.target_duration === undefined ? cur.target_duration : patch.target_duration,
      project_id: patch.project_id === undefined ? cur.project_id : patch.project_id,
      status: patch.status ?? cur.status,
    });
  }

  deleteScript(id: string) {
    const t = now();
    this.db.run("UPDATE scripts SET deleted_at=?, updated_at=? WHERE id=?", t, t, id);
  }

  getScript(id: string) {
    const r = this.db.get("SELECT * FROM scripts WHERE id=?", id);
    if (!r) throw new NotFound(`Script ${id} not found`);
    const takes = this.db.all("SELECT * FROM recordings WHERE script_id=? AND status='ready' ORDER BY take_number", id);
    return { ...scriptView(r), recordings: takes.map(recordingView) };
  }

  listScripts(f: { project_id?: string; query?: string; since?: string; include_deleted?: boolean } = {}) {
    const where: string[] = [];
    const args: any[] = [];
    if (!f.include_deleted) where.push("deleted_at IS NULL");
    if (f.project_id) { where.push("project_id=?"); args.push(f.project_id); }
    if (f.since) { where.push("updated_at>?"); args.push(f.since); }
    if (f.query) { where.push("(title LIKE ? OR body LIKE ?)"); args.push(`%${f.query}%`, `%${f.query}%`); }
    const rows = this.db.all(
      `SELECT * FROM scripts ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC`, ...args);
    return rows.map(scriptView);
  }

  private touchProject(id: string, minStatus?: string) {
    const t = now();
    if (minStatus) this.db.run("UPDATE projects SET status=CASE WHEN status='draft' THEN ? ELSE status END, updated_at=? WHERE id=?", minStatus, t, id);
    else this.db.run("UPDATE projects SET updated_at=? WHERE id=?", t, id);
  }

  // ───────────────────────── recordings ─────────────────────────
  getRecording(id: string) {
    const r = this.db.get("SELECT * FROM recordings WHERE id=?", id);
    if (!r) throw new NotFound(`Recording ${id} not found`);
    return r;
  }

  listRecordings(f: { script_id?: string; project_id?: string; approved_only?: boolean } = {}) {
    const where = ["status='ready'"];
    const args: any[] = [];
    if (f.script_id) { where.push("script_id=?"); args.push(f.script_id); }
    if (f.project_id) { where.push("project_id=?"); args.push(f.project_id); }
    if (f.approved_only) where.push("approved=1");
    return this.db.all(`SELECT * FROM recordings WHERE ${where.join(" AND ")} ORDER BY created_at DESC`, ...args).map(recordingView);
  }

  setApproved(id: string, approved: boolean) {
    const r = this.getRecording(id);
    this.db.tx(() => {
      // One approved take per script.
      if (approved && r.script_id) this.db.run("UPDATE recordings SET approved=0 WHERE script_id=?", r.script_id);
      this.db.run("UPDATE recordings SET approved=?, updated_at=? WHERE id=?", approved ? 1 : 0, now(), id);
    });
    if (approved && r.project_id) this.touchProject(r.project_id, "editing");
    return recordingView(this.getRecording(id));
  }

  downloadUrl(type: "recording" | "asset", id: string, ttl?: number) {
    if (type === "recording") {
      const r = this.getRecording(id);
      if (r.status !== "ready") throw new BadRequest("Recording upload is not complete yet");
      return this.storage.sign("recordings", r.file_name, ttl, `take${r.take_number}.${r.format}`);
    }
    const a = this.getAsset(id);
    return this.storage.sign("assets", a.file_name, ttl);
  }

  // ───────────────────────── assets ─────────────────────────
  getAsset(id: string) {
    const a = this.db.get("SELECT * FROM assets WHERE id=?", id);
    if (!a) throw new NotFound(`Asset ${id} not found`);
    return a;
  }

  async addAsset(a: {
    project_id?: string | null; kind: string; label?: string; file: string; ext: string;
    source_recording_id?: string | null; source_asset_id?: string | null; meta?: object;
  }) {
    const id = newId();
    const fileName = `${id}.${a.ext}`;
    const dest = this.storage.path("assets", fileName);
    fs.renameSync(a.file, dest);
    let info: Partial<ProbeResult> = {};
    if (/^(mp4|mov|m4a|wav|mp3|aac|png|jpg|jpeg|webp)$/.test(a.ext)) {
      try { info = await probe(this.cfg, dest); } catch { /* not media */ }
    }
    this.db.run(
      `INSERT INTO assets (id,project_id,kind,label,source_recording_id,source_asset_id,file_name,mime,size,duration,width,height,meta,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, a.project_id ?? null, a.kind, a.label ?? "", a.source_recording_id ?? null, a.source_asset_id ?? null,
      fileName, mimeFor(a.ext), fs.statSync(dest).size, info.duration || null, info.width ?? null, info.height ?? null,
      JSON.stringify(a.meta ?? {}), now());
    return assetView(this.getAsset(id));
  }

  projectAssets(projectId: string) {
    const project = this.getProject(projectId);
    const scripts = this.listScripts({ project_id: projectId });
    const recordings = this.listRecordings({ project_id: projectId });
    const assets = this.db.all("SELECT * FROM assets WHERE project_id=? ORDER BY created_at DESC", projectId).map(assetView);
    const reels = this.listReels(projectId);
    return { project, scripts, recordings, assets, reels };
  }

  /** A recording or an asset, by id. */
  async media(id: string): Promise<Media> {
    const r = this.db.get("SELECT * FROM recordings WHERE id=?", id);
    if (r) {
      if (r.status !== "ready") throw new BadRequest("Recording upload is not complete yet");
      const file = this.storage.path("recordings", r.file_name);
      return { id, type: "recording", file, info: await probe(this.cfg, file), projectId: r.project_id, scriptId: r.script_id, row: r };
    }
    const a = this.db.get("SELECT * FROM assets WHERE id=?", id);
    if (!a) throw new NotFound(`No recording or asset with id ${id}`);
    const file = this.storage.path("assets", a.file_name);
    let scriptId: string | null = null;
    if (a.source_recording_id) scriptId = this.db.get("SELECT script_id FROM recordings WHERE id=?", a.source_recording_id)?.script_id ?? null;
    return { id, type: "asset", file, info: await probe(this.cfg, file), projectId: a.project_id, scriptId, row: a };
  }

  // ───────────────────────── transcripts ─────────────────────────
  getTranscript(mediaId: string) {
    const t = this.db.get("SELECT * FROM transcripts WHERE recording_id=?", mediaId);
    if (!t) return null;
    return { media_id: mediaId, language: t.language, text: t.text, words: parseJson<Word[]>(t.segments, []), source: t.source, created_at: t.created_at };
  }

  saveTranscript(mediaId: string, language: string, text: string, words: Word[], source: string) {
    this.db.run(
      `INSERT INTO transcripts (recording_id,language,text,segments,source,created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(recording_id) DO UPDATE SET language=excluded.language, text=excluded.text, segments=excluded.segments, source=excluded.source, created_at=excluded.created_at`,
      mediaId, language, text, JSON.stringify(words), source, now());
    return this.getTranscript(mediaId)!;
  }

  /** Words for a media item; for a silence-cut asset, derives them from the original's transcript. */
  wordsFor(mediaId: string): Word[] | null {
    const t = this.getTranscript(mediaId);
    if (t) return t.words;
    const a = this.db.get("SELECT * FROM assets WHERE id=?", mediaId);
    if (!a) return null;
    const parentId = a.source_asset_id ?? a.source_recording_id;
    if (!parentId) return null;
    const parent = this.wordsFor(parentId);
    if (!parent) return null;
    const keep = parseJson<any>(a.meta, {}).keep_intervals as Interval[] | undefined;
    if (!keep) return parent; // enhancement keeps timing intact
    const out: Word[] = [];
    for (const w of parent) {
      const s = mapTime(w.start, keep), e = mapTime(w.end, keep);
      if (s !== null && e !== null && e > s) out.push({ ...w, start: s, end: e });
    }
    return out;
  }

  // ───────────────────────── reels ─────────────────────────
  submitReel(r: { project_id?: string | null; asset_id: string; title: string; caption?: string }) {
    const a = this.getAsset(r.asset_id);
    if (!a.mime.startsWith("video/")) throw new BadRequest("asset_id must point to a rendered video");
    const projectId = r.project_id ?? a.project_id;
    const id = newId(), t = now();
    this.db.run("INSERT INTO reels (id,project_id,asset_id,title,caption,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
      id, projectId, r.asset_id, r.title, r.caption ?? "", "delivered", t, t);
    if (projectId) this.updateProjectStatus(projectId, "review");
    return this.getReel(id);
  }

  getReel(id: string) {
    const r = this.db.get<{ id: string; project_id: string | null; asset_id: string; title: string; caption: string; status: string; created_at: string; updated_at: string }>("SELECT * FROM reels WHERE id=?", id);
    if (!r) throw new NotFound(`Reel ${id} not found`);
    const a = this.getAsset(r.asset_id);
    return { ...r, asset: assetView(a) };
  }

  listReels(projectId?: string) {
    const rows = projectId
      ? this.db.all("SELECT id FROM reels WHERE project_id=? ORDER BY created_at DESC", projectId)
      : this.db.all("SELECT id FROM reels ORDER BY created_at DESC");
    return rows.map((r) => this.getReel(r.id));
  }

  // ───────────────────────── jobs ─────────────────────────
  enqueue(type: string, input: object) {
    if (!this.handlers[type]) throw new BadRequest(`Unknown job type ${type}`);
    const id = newId(), t = now();
    this.db.run("INSERT INTO jobs (id,type,status,input,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      id, type, "queued", JSON.stringify(input), t, t);
    setImmediate(() => this.pump());
    return this.getJob(id);
  }

  getJob(id: string) {
    const j = this.db.get("SELECT * FROM jobs WHERE id=?", id);
    if (!j) throw new NotFound(`Job ${id} not found`);
    return {
      id: j.id, type: j.type, status: j.status, progress: Math.round(j.progress * 100) / 100,
      input: parseJson(j.input, {}), output: parseJson(j.output, null), error: j.error,
      created_at: j.created_at, updated_at: j.updated_at,
    };
  }

  /** Resolves when no job is queued or running (used by tests). */
  waitIdle(): Promise<void> {
    if (this.running === 0 && !this.db.get("SELECT 1 FROM jobs WHERE status='queued'")) return Promise.resolve();
    return new Promise((r) => this.idle.push(r));
  }

  start() {
    this.pump();
  }

  private pump() {
    while (this.running < this.cfg.jobConcurrency) {
      const j = this.db.get("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at LIMIT 1");
      if (!j) break;
      this.db.run("UPDATE jobs SET status='running', updated_at=? WHERE id=?", now(), j.id);
      this.running++;
      this.execute(j).finally(() => {
        this.running--;
        this.pump();
        if (this.running === 0 && !this.db.get("SELECT 1 FROM jobs WHERE status='queued'")) {
          this.idle.splice(0).forEach((r) => r());
        }
      });
    }
  }

  private async execute(j: Row) {
    const workDir = fs.mkdtempSync(path.join(this.storage.dir("tmp"), `job-${j.type}-`));
    let last = 0;
    const progress = (p: number) => {
      if (p - last < 0.02 && p < 1) return;
      last = p;
      this.db.run("UPDATE jobs SET progress=?, updated_at=? WHERE id=?", p, now(), j.id);
    };
    try {
      const out = await this.handlers[j.type](parseJson(j.input, {}), { jobId: j.id, workDir, progress });
      this.db.run("UPDATE jobs SET status='succeeded', progress=1, output=?, updated_at=? WHERE id=?", JSON.stringify(out), now(), j.id);
    } catch (e: any) {
      this.db.run("UPDATE jobs SET status='failed', error=?, updated_at=? WHERE id=?", String(e?.message ?? e).slice(0, 4000), now(), j.id);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  private parentIds(m: Media) {
    return m.type === "recording"
      ? { source_recording_id: m.id, source_asset_id: null }
      : { source_recording_id: m.row.source_recording_id, source_asset_id: m.id };
  }

  private async jobRemoveSilence(i: any, c: JobContext) {
    const m = await this.media(i.media_id);
    const silences = await detectSilences(this.cfg, m.file, i.noise_db ?? -35, i.min_silence ?? 0.45);
    const keep = keepIntervals(silences, m.info.duration, i.padding ?? 0.12);
    const ext = m.info.hasVideo ? "mp4" : (i.format ?? "wav");
    const out = path.join(c.workDir, `out.${ext}`);
    const total = await cutToIntervals(this.cfg, m.file, out, keep, m.info, path.join(c.workDir, "cut.filter"), c.progress);
    const asset = await this.addAsset({
      project_id: m.projectId, kind: "processed", label: "بدون صمت", file: out, ext, ...this.parentIds(m),
      meta: { operation: "remove_silence", keep_intervals: keep, removed_seconds: Math.round((m.info.duration - total) * 100) / 100 },
    });
    return { asset, original_seconds: m.info.duration, new_seconds: total, cuts: Math.max(0, keep.length - 1) };
  }

  private async jobEnhance(i: any, c: JobContext) {
    const m = await this.media(i.media_id);
    const ext = m.info.hasVideo ? "mp4" : (i.format ?? "wav");
    const out = path.join(c.workDir, `out.${ext}`);
    await enhanceAudio(this.cfg, m.file, out, m.info, c.progress);
    const asset = await this.addAsset({
      project_id: m.projectId, kind: "processed", label: "صوت محسّن", file: out, ext, ...this.parentIds(m),
      meta: { operation: "enhance_audio", loudness_target_lufs: -14 },
    });
    return { asset };
  }

  private async jobTranscribe(i: any, c: JobContext) {
    const m = await this.media(i.media_id);
    const language = i.language ?? "ar";
    const scriptBody = m.scriptId ? this.db.get("SELECT body FROM scripts WHERE id=?", m.scriptId)?.body : undefined;
    let result;
    if (whisperAvailable(this.cfg) && i.mode !== "script") {
      result = await transcribeWithWhisper(this.cfg, m.file, c.workDir, language, scriptBody);
    } else {
      const text = i.script_text ?? scriptBody;
      if (!text) throw new Error("No speech model installed on the server and no script text to align with.");
      result = alignScript(text, await speechIntervals(this.cfg, m.file, m.info.duration), language);
    }
    c.progress(1);
    return this.saveTranscript(m.id, result.language, result.text, result.words, result.source);
  }

  private async jobSubtitles(i: any, c: JobContext) {
    const m = await this.media(i.media_id);
    const words = this.wordsFor(m.id);
    if (!words?.length) throw new Error("No transcript yet: run transcribe_recording first.");
    const [w, h] = (i.resolution ?? "1080x1920").split("x").map(Number);
    const captions = buildCaptions(words, i.style as SubtitleStyle);
    const assFile = path.join(c.workDir, "subs.ass");
    const srtFile = path.join(c.workDir, "subs.srt");
    fs.writeFileSync(assFile, buildAss(w, h, captions, [], i.style));
    fs.writeFileSync(srtFile, buildSrt(captions));
    const ass = await this.addAsset({ project_id: m.projectId, kind: "subtitle", label: "ترجمة ASS", file: assFile, ext: "ass", ...this.parentIds(m), meta: { captions: captions.length } });
    const srt = await this.addAsset({ project_id: m.projectId, kind: "subtitle", label: "ترجمة SRT", file: srtFile, ext: "srt", ...this.parentIds(m), meta: { captions: captions.length } });
    return { ass, srt, captions: captions.length };
  }

  private async jobImport(i: any, c: JobContext) {
    const url = new URL(i.url);
    if (url.protocol !== "https:") throw new Error("Only https URLs can be imported");
    if (this.cfg.importAllowHosts.length && !this.cfg.importAllowHosts.includes(url.hostname.toLowerCase())) {
      throw new Error(`Host ${url.hostname} is not in IMPORT_ALLOW_HOSTS`);
    }
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(url.hostname) || url.hostname.endsWith(".internal")) {
      throw new Error("Private addresses are not allowed");
    }
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    const extByType: Record<string, string> = {
      "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov",
      "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a",
    };
    const ext = extByType[type.split(";")[0].trim()] ?? path.extname(url.pathname).slice(1).toLowerCase();
    if (!/^(png|jpg|jpeg|webp|mp4|mov|mp3|wav|m4a)$/.test(ext)) throw new Error(`Unsupported file type (${type || "unknown"})`);
    const file = path.join(c.workDir, `import.${ext}`);
    const max = 2 * 1024 * 1024 * 1024;
    let size = 0;
    const ws = fs.createWriteStream(file);
    for await (const chunk of res.body as any) {
      size += chunk.length;
      if (size > max) { ws.destroy(); throw new Error("File larger than 2 GB"); }
      if (!ws.write(chunk)) await new Promise((r) => ws.once("drain", r));
    }
    await new Promise<void>((r, j) => ws.end((e?: Error | null) => (e ? j(e) : r())));
    const kind = /^(png|jpg|jpeg|webp)$/.test(ext) ? "image" : /^(mp3|wav|m4a)$/.test(ext) ? (i.kind === "music" ? "music" : "audio") : "video";
    return { asset: await this.addAsset({ project_id: i.project_id ?? null, kind, label: i.label ?? url.pathname.split("/").pop() ?? "", file, ext, meta: { source_url: url.origin + url.pathname } }) };
  }

  private async jobCompose(i: any, c: JobContext) {
    const base = await this.media(i.base_media_id);
    const [W, H] = (i.resolution ?? "1080x1920").split("x").map(Number);
    if (W / H !== 9 / 16) throw new BadRequest("resolution must be 9:16 (1080x1920 or 2160x3840)");
    const scenes = [];
    for (const s of i.scenes ?? []) {
      let overlay;
      if (s.overlay_asset_id) {
        const a = await this.media(s.overlay_asset_id);
        overlay = { file: a.file, kind: a.info.hasVideo && a.info.duration > 0.1 && !/^image\//.test(a.row.mime ?? "") ? "video" as const : "image" as const, info: a.info, offset: s.overlay_offset ?? 0 };
      }
      scenes.push({ start: s.start, end: s.end, layout: s.layout as Layout, zoom: s.zoom as Zoom, overlay });
    }
    const music = i.music_asset_id ? { file: (await this.media(i.music_asset_id)).file, volume: i.music_volume } : undefined;
    const words = i.captions === false ? undefined : this.wordsFor(base.id) ?? undefined;
    const out = path.join(c.workDir, "reel.mp4");
    const plan = await renderReel(
      { ...this.cfg, fontsDir: this.cfg.fontsDir },
      {
        width: W, height: H, base: { file: base.file, info: base.info }, scenes, words,
        captions: i.captions !== false, captionStyle: i.caption_style, overlays: (i.text_overlays ?? []) as TextOverlay[],
        music, background: i.background,
      },
      path.join(c.workDir, "render"), out, c.progress, buildCaptions);
    const asset = await this.addAsset({
      project_id: i.project_id ?? base.projectId, kind: "render", label: i.title ?? "ريل", file: out, ext: "mp4",
      ...this.parentIds(base),
      meta: { operation: "compose_reel", resolution: `${W}x${H}`, scenes: scenes.length, captions: plan.captions.length, has_transcript: !!words },
    });
    return { asset, duration_seconds: plan.duration, captions: plan.captions.length, warning: words ? undefined : "No transcript found — rendered without captions. Run transcribe_recording first for subtitles." };
  }
}

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "nova-"));
