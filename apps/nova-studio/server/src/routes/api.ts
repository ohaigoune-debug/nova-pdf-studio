import express, { type Request, type Response, type NextFunction } from "express";
import fs from "node:fs";
import { now, newId } from "../db.js";
import { safeEqual, sha256File } from "../storage.js";
import { probe } from "../media/ffmpeg.js";
import { Studio, BadRequest, recordingView } from "../studio.js";

/**
 * REST API used by the iPhone/iPad app (Bearer APP_TOKEN).
 *
 * Resumable upload protocol (works across network drops and app restarts):
 *   POST  /api/uploads                 → create {upload_id, recording_id, offset}
 *   HEAD  /api/uploads/:id             → Upload-Offset header (how much the server already has)
 *   PATCH /api/uploads/:id             → body = next chunk, header Upload-Offset = where it starts
 * When offset reaches the declared size the file is verified (SHA-256) and the recording becomes ready.
 */
export function apiRouter(studio: Studio): express.Router {
  const r = express.Router();
  const { db, storage, cfg } = studio;

  r.use((req: Request, res: Response, next: NextFunction) => {
    const h = req.headers.authorization ?? "";
    const tok = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!tok || !safeEqual(tok, cfg.appToken)) return res.status(401).json({ error: "unauthorized" });
    next();
  });

  r.get("/me", (_req, res) => res.json({ ok: true, server_time: now(), version: "1.0.0" }));

  // Pull everything that changed since the last sync (scripts from Claude, project status, reels).
  r.get("/sync", (req, res) => {
    const since = typeof req.query.since === "string" ? req.query.since : undefined;
    res.json({
      server_time: now(),
      projects: studio.listProjects(),
      scripts: studio.listScripts({ since, include_deleted: !!since }),
      reels: studio.listReels().map((x) => ({
        ...x,
        download: studio.downloadUrl("asset", x.asset_id, 6 * 3600),
      })),
      recordings: studio.listRecordings(),
    });
  });

  // Projects created on the device (client-generated UUID).
  r.put("/projects/:id", express.json(), (req, res) => {
    const b = req.body ?? {};
    res.json(studio.upsertProject(req.params.id, String(b.title ?? "").trim() || "مشروع جديد", b.description ?? "", b.status));
  });

  // Scripts created or edited on the device (client generates the UUID so offline edits sync cleanly).
  r.put("/scripts/:id", express.json({ limit: "2mb" }), (req, res) => {
    const b = req.body ?? {};
    res.json(studio.upsertScript({
      id: req.params.id, project_id: b.project_id ?? null, title: b.title, body: b.body, notes: b.notes,
      target_duration: b.target_duration ?? null, source: "app", status: b.status,
    }));
  });

  r.delete("/scripts/:id", (req, res) => {
    studio.deleteScript(req.params.id);
    res.status(204).end();
  });

  r.patch("/recordings/:id", express.json(), (req, res) => {
    if (typeof req.body?.approved !== "boolean") throw new BadRequest("approved (boolean) required");
    res.json(studio.setApproved(req.params.id, req.body.approved));
  });

  r.get("/recordings/:id", (req, res) => res.json(recordingView(studio.getRecording(req.params.id))));

  // ───── resumable uploads ─────
  r.post("/uploads", express.json(), (req, res) => {
    const b = req.body ?? {};
    const size = Number(b.size);
    if (!Number.isFinite(size) || size <= 0 || size > 50 * 1024 ** 3) throw new BadRequest("size must be 1..50GB");
    const kind = b.kind === "video" ? "video" : b.kind === "audio" ? "audio" : null;
    if (!kind) throw new BadRequest("kind must be audio or video");
    const format = String(b.format ?? "").toLowerCase();
    if (!/^(m4a|wav|mov|mp4)$/.test(format)) throw new BadRequest("format must be m4a, wav, mov or mp4");
    if (b.sha256 && !/^[a-f0-9]{64}$/.test(b.sha256)) throw new BadRequest("sha256 must be hex");

    // Idempotent: the app sends its local recording UUID, so a retried create resumes the same upload.
    const recId = typeof b.recording_id === "string" && /^[0-9a-fA-F-]{36}$/.test(b.recording_id) ? b.recording_id.toLowerCase() : newId();
    const existing = db.get("SELECT * FROM recordings WHERE id=?", recId);
    if (existing) {
      const up = db.get("SELECT * FROM uploads WHERE recording_id=?", recId);
      return res.json({ upload_id: up?.id ?? null, recording_id: recId, offset: up?.offset ?? existing.size, status: existing.status });
    }
    let scriptId = b.script_id ?? null;
    let projectId = b.project_id ?? null;
    if (scriptId) {
      const s = db.get("SELECT id, project_id FROM scripts WHERE id=?", scriptId);
      if (!s) scriptId = null; // script never synced; keep the recording anyway
      else projectId = projectId ?? s.project_id;
    }
    const take = Number(b.take_number) || ((db.get<{ n: number }>("SELECT MAX(take_number) n FROM recordings WHERE script_id=?", scriptId)?.n ?? 0) + 1);
    const t = now();
    const uploadId = newId();
    const fileName = `${recId}.${format}`;
    db.tx(() => {
      db.run(
        `INSERT INTO recordings (id,script_id,project_id,take_number,kind,format,file_name,size,sha256,approved,status,meta,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        recId, scriptId, projectId, take, kind, format, fileName, size, b.sha256 ?? null, b.approved ? 1 : 0, "uploading",
        JSON.stringify(b.meta ?? {}), b.recorded_at ?? t, t);
      db.run("INSERT INTO uploads (id,recording_id,total_size,offset,created_at) VALUES (?,?,?,0,?)", uploadId, recId, size, t);
    });
    fs.writeFileSync(storage.path("uploads", uploadId), "");
    res.status(201).json({ upload_id: uploadId, recording_id: recId, offset: 0, status: "uploading" });
  });

  r.head("/uploads/:id", (req, res) => {
    const up = db.get("SELECT * FROM uploads WHERE id=?", req.params.id);
    if (!up) return res.status(404).end();
    res.set({ "Upload-Offset": String(up.offset), "Upload-Length": String(up.total_size), "Cache-Control": "no-store" }).status(200).end();
  });

  r.patch(
    "/uploads/:id",
    express.raw({ type: () => true, limit: cfg.maxChunkBytes }),
    async (req, res) => {
      const up = db.get("SELECT * FROM uploads WHERE id=?", req.params.id);
      if (!up) return res.status(404).json({ error: "unknown upload" });
      if (up.completed_at) return res.json({ offset: up.offset, complete: true, recording: recordingView(studio.getRecording(up.recording_id)) });
      const offset = Number(req.headers["upload-offset"]);
      if (offset !== up.offset) {
        return res.status(409).set("Upload-Offset", String(up.offset)).json({ error: "offset mismatch", offset: up.offset });
      }
      const chunk = req.body as Buffer;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0) throw new BadRequest("empty chunk");
      if (offset + chunk.length > up.total_size) throw new BadRequest("chunk exceeds declared size");
      const partPath = storage.path("uploads", up.id);
      // Truncate to the committed offset first: a chunk interrupted mid-write is discarded cleanly.
      const fd = fs.openSync(partPath, "r+");
      try {
        fs.ftruncateSync(fd, offset);
        fs.writeSync(fd, chunk, 0, chunk.length, offset);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const newOffset = offset + chunk.length;
      db.run("UPDATE uploads SET offset=? WHERE id=?", newOffset, up.id);
      if (newOffset < up.total_size) return res.set("Upload-Offset", String(newOffset)).json({ offset: newOffset, complete: false });

      // Finalise.
      const rec = studio.getRecording(up.recording_id);
      const hash = await sha256File(partPath);
      if (rec.sha256 && rec.sha256 !== hash) {
        fs.writeFileSync(partPath, "");
        db.run("UPDATE uploads SET offset=0 WHERE id=?", up.id);
        return res.status(422).json({ error: "checksum mismatch — upload restarted", offset: 0 });
      }
      const dest = storage.path("recordings", rec.file_name);
      fs.renameSync(partPath, dest);
      let info: any = {};
      try { info = await probe(cfg, dest); } catch { /* unreadable media is still kept */ }
      const t = now();
      db.tx(() => {
        db.run(
          "UPDATE recordings SET status='ready', sha256=?, duration=?, width=?, height=?, updated_at=? WHERE id=?",
          hash, info.duration ?? null, info.width ?? null, info.height ?? null, t, rec.id);
        db.run("UPDATE uploads SET completed_at=? WHERE id=?", t, up.id);
        if (rec.project_id) db.run("UPDATE projects SET status=CASE WHEN status IN ('draft','scripting') THEN 'recording' ELSE status END, updated_at=? WHERE id=?", t, rec.project_id);
      });
      res.set("Upload-Offset", String(newOffset)).json({ offset: newOffset, complete: true, recording: recordingView(studio.getRecording(rec.id)) });
    },
  );

  r.get("/reels/:id/download", (req, res) => {
    const reel = studio.getReel(req.params.id);
    res.json(storage.sign("assets", studio.getAsset(reel.asset_id).file_name, 6 * 3600, `${reel.title}.mp4`));
  });

  return r;
}
