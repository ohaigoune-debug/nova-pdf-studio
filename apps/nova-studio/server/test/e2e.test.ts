import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/app.js";
import { probe } from "../src/media/ffmpeg.js";

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://localhost:${PORT}`;
const APP_TOKEN = crypto.randomBytes(24).toString("hex");
const OWNER_PASSWORD = "correct horse battery";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nova-studio-test-"));
const fake = path.join(dir, "fake-whisper.sh");

let server: Server;
let ctx: ReturnType<typeof createApp>;
let accessToken = "";
let mcp: Client;

const api = (p: string, init: RequestInit = {}) =>
  fetch(BASE + "/api" + p, { ...init, headers: { Authorization: `Bearer ${APP_TOKEN}`, ...(init.headers ?? {}) } });

const SCRIPT = "مرحبا بكم. اليوم سنتحدث عن صناعة محتوى قصير احترافي باستخدام الذكاء الاصطناعي.";

function makeMedia() {
  // 7 s portrait video with speech-like tone bursts separated by real silences.
  const audio =
    "aevalsrc='if(lt(t,1.5)+between(t,2.5,4)+between(t,5.2,7),0.5*sin(2*PI*220*t),0)':s=48000:d=7";
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=7", "-f", "lavfi", "-i", audio,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(dir, "take.mov")]);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=s=800x600:d=1", "-frames:v", "1", path.join(dir, "broll.png")]);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r: any = await mcp.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content?.[0]?.text}`);
  return JSON.parse(r.content[0].text);
}

async function waitJob(job: any) {
  const deadline = Date.now() + 240_000;
  let j = job;
  while (j.status === "queued" || j.status === "running") {
    if (Date.now() > deadline) throw new Error("job timeout");
    j = await call("get_job_status", { job_id: job.id, wait_seconds: 5 });
  }
  if (j.status !== "succeeded") throw new Error(`job ${j.type} failed: ${j.error}`);
  return j.output;
}

beforeAll(async () => {
  makeMedia();
  fs.writeFileSync(fake, `#!/bin/sh
# Minimal stand-in for whisper.cpp: writes JSON with word offsets to <-of>.json
while [ $# -gt 0 ]; do [ "$1" = "-of" ] && OUT="$2"; shift; done
cat > "$OUT.json" <<'J'
{"transcription":[{"offsets":{"from":100,"to":500},"text":" مرحبا"},{"offsets":{"from":500,"to":900},"text":" بكم"},{"offsets":{"from":900,"to":950},"text":"."},{"offsets":{"from":2600,"to":3200},"text":" اليوم"},{"offsets":{"from":3200,"to":3900},"text":" سنتحدث"}]}
J
`, { mode: 0o755 });
  const cfg = loadConfig({
    PUBLIC_URL: BASE, PORT: String(PORT), DATA_DIR: path.join(dir, "data"),
    SIGNING_SECRET: crypto.randomBytes(32).toString("hex"), OWNER_PASSWORD, APP_TOKEN,
    FONTS_DIR: path.resolve("fonts"), JOB_CONCURRENCY: "1", MAX_CHUNK_BYTES: String(1024 * 1024),
    WHISPER_BIN: "/nonexistent", WHISPER_MODEL: "/nonexistent",
  } as any);
  ctx = createApp(cfg);
  await new Promise<void>((r) => { server = ctx.app.listen(PORT, "127.0.0.1", () => r()); });
}, 60_000);

afterAll(async () => {
  await mcp?.close().catch(() => {});
  await new Promise((r) => server?.close(r));
  ctx?.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("basics", () => {
  it("serves health and privacy without auth", async () => {
    expect((await (await fetch(BASE + "/health")).json()).ok).toBe(true);
    const html = await (await fetch(BASE + "/privacy")).text();
    expect(html).toContain("سياسة الخصوصية");
  });

  it("rejects the app API without the token", async () => {
    expect((await fetch(BASE + "/api/me")).status).toBe(401);
    expect((await fetch(BASE + "/api/me", { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await api("/me")).status).toBe(200);
  });

  it("rejects MCP without OAuth and advertises the metadata", async () => {
    const r = await fetch(BASE + "/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("oauth-protected-resource");
    const meta = await (await fetch(BASE + "/.well-known/oauth-authorization-server")).json();
    expect(meta.code_challenge_methods_supported).toContain("S256");
    expect(meta.registration_endpoint).toBeTruthy();
  });
});

describe("OAuth for Claude", () => {
  it("registers, asks the owner password, and issues rotating tokens with PKCE", async () => {
    const redirect = "https://claude.ai/api/mcp/auth_callback";
    const reg = await (await fetch(BASE + "/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    })).json();
    expect(reg.client_id).toBeTruthy();

    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: BASE + "/mcp" });
    const page = await (await fetch(`${BASE}/authorize?${q}`)).text();
    expect(page).toContain("كلمة مرور المالك");
    const sealed = page.match(/name="request" value="([^"]+)"/)![1];

    const bad = await fetch(BASE + "/oauth/approve", { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request: sealed, password: "nope" }) });
    expect(bad.status).toBe(401);

    const ok = await fetch(BASE + "/oauth/approve", { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request: sealed, password: OWNER_PASSWORD }) });
    expect(ok.status).toBe(302);
    const loc = new URL(ok.headers.get("location")!);
    expect(loc.searchParams.get("state")).toBe("xyz");
    const code = loc.searchParams.get("code")!;

    const wrongVerifier = await fetch(BASE + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: "x".repeat(50), client_id: reg.client_id, redirect_uri: redirect }) });
    expect(wrongVerifier.status).toBe(400);

    // The failed attempt above did not consume the code (PKCE is checked first), so this succeeds.
    const tok = await (await fetch(BASE + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirect }) })).json();
    expect(tok.access_token).toBeTruthy();
    expect(tok.refresh_token).toBeTruthy();

    const reused = await fetch(BASE + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirect }) });
    expect(reused.status).toBe(400);

    const refreshed = await (await fetch(BASE + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }) })).json();
    expect(refreshed.access_token).toBeTruthy();
    const replay = await fetch(BASE + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }) });
    expect(replay.status).toBe(400);
    accessToken = refreshed.access_token;

    mcp = new Client({ name: "test", version: "1" });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  });
});

describe("Claude → app → Claude scenario", () => {
  let projectId = "", scriptId = "", recordingId = "";

  it("exposes every required MCP tool", async () => {
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    for (const n of ["create_project", "list_projects", "create_script", "update_script", "list_scripts", "get_script",
      "list_recordings", "get_recording_metadata", "get_recording_download_url", "get_transcript", "get_project_assets",
      "submit_reel", "update_project_status", "remove_silence", "enhance_audio", "transcribe_recording",
      "generate_subtitles", "import_asset_from_url", "compose_reel", "get_job_status"]) {
      expect(names).toContain(n);
    }
  });

  it("Claude writes a script and the app receives it on sync", async () => {
    projectId = (await call("create_project", { title: "ريل الذكاء الاصطناعي" })).id;
    const s = await call("create_script", { title: "مقدمة", body: SCRIPT, project_id: projectId, target_duration_seconds: 30 });
    scriptId = s.id;
    expect(s.word_count).toBeGreaterThan(5);
    await call("update_script", { script_id: scriptId, notes: "بنبرة حماسية" });
    const sync = await (await api("/sync")).json();
    const got = sync.scripts.find((x: any) => x.id === scriptId);
    expect(got.body).toBe(SCRIPT);
    expect(got.notes).toBe("بنبرة حماسية");
    expect(got.version).toBe(2);
    expect(sync.projects[0].status).toBe("scripting");
  });

  it("the app edits a script offline and pushes it", async () => {
    const id = crypto.randomUUID();
    const r = await api(`/scripts/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "من التطبيق", body: "نص كتب على الآيباد" }) });
    expect(r.status).toBe(200);
    const list = await call("list_scripts", { query: "الآيباد" });
    expect(list[0].id).toBe(id);
  });

  it("uploads a take in chunks and resumes after an interruption", async () => {
    const file = fs.readFileSync(path.join(dir, "take.mov"));
    const sha = crypto.createHash("sha256").update(file).digest("hex");
    recordingId = crypto.randomUUID();
    const create = await (await api("/uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recording_id: recordingId, script_id: scriptId, kind: "video", format: "mov", size: file.length, sha256: sha, take_number: 1, meta: { device: "test" } }) })).json();
    expect(create.offset).toBe(0);
    const chunk = 64 * 1024;
    const send = (off: number) => api(`/uploads/${create.upload_id}`, { method: "PATCH", headers: { "Upload-Offset": String(off), "Content-Type": "application/offset+octet-stream" }, body: file.subarray(off, Math.min(file.length, off + chunk)) });

    expect((await send(0)).status).toBe(200);
    // Connection drop: client lost track and retries a stale offset → server tells it where to resume.
    const stale = await send(0);
    expect(stale.status).toBe(409);
    // Idempotent create after an app restart returns the same upload.
    const again = await (await api("/uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recording_id: recordingId, kind: "video", format: "mov", size: file.length }) })).json();
    expect(again.upload_id).toBe(create.upload_id);
    let off = Number((await api(`/uploads/${create.upload_id}`, { method: "HEAD" })).headers.get("upload-offset"));
    expect(off).toBe(chunk);
    let last: any;
    while (off < file.length) {
      last = await (await send(off)).json();
      off = last.offset;
    }
    expect(last.complete).toBe(true);
    expect(last.recording.status).toBe("ready");
    expect(last.recording.duration_seconds).toBeGreaterThan(6.5);
    expect(last.recording.sha256).toBe(sha);
  });

  it("the owner approves the take; Claude finds it and downloads it via a signed link", async () => {
    await api(`/recordings/${recordingId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved: true }) });
    const recs = await call("list_recordings", { script_id: scriptId, approved_only: true });
    expect(recs.map((r: any) => r.id)).toEqual([recordingId]);
    const meta = await call("get_recording_metadata", { recording_id: recordingId });
    expect(meta.width).toBe(360);
    expect(meta.script.title).toBe("مقدمة");
    const { url } = await call("get_recording_download_url", { recording_id: recordingId });
    const dl = await fetch(url);
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).length).toBe(fs.statSync(path.join(dir, "take.mov")).size);
    const ranged = await fetch(url, { headers: { Range: "bytes=0-99" } });
    expect(ranged.status).toBe(206);
    const tampered = url.replace(/sig=[^&]+/, "sig=AAAA");
    expect((await fetch(tampered)).status).toBe(403);
  });

  it("removes silences and maps the transcript onto the cut", async () => {
    const tr = await call("transcribe_recording", { media_id: recordingId, mode: "script" });
    const transcript = await waitJob(tr);
    expect(transcript.source).toBe("script-alignment");
    expect(transcript.words.length).toBe(SCRIPT.split(/\s+/).length);
    const out = await waitJob(await call("remove_silence", { media_id: recordingId }));
    expect(out.new_seconds).toBeLessThan(6.2);
    expect(out.new_seconds).toBeGreaterThan(4);
    const info = await probe({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" }, path.join(dir, "data/files/assets", out.asset.id + ".mp4"));
    expect(Math.abs(info.duration - out.new_seconds)).toBeLessThan(0.15);
    const t = await call("get_transcript", { media_id: out.asset.id });
    expect(t.derived_from_parent).toBe(true);
    expect(t.words.length).toBeGreaterThan(5);
  }, 120_000);

  it("enhances audio without touching the picture", async () => {
    const out = await waitJob(await call("enhance_audio", { media_id: recordingId }));
    expect(out.asset.meta.operation).toBe("enhance_audio");
    expect(out.asset.width).toBe(360);
  }, 120_000);

  it("builds Arabic subtitles", async () => {
    const out = await waitJob(await call("generate_subtitles", { media_id: recordingId }));
    const { url } = await call("get_asset_download_url", { asset_id: out.ass.id });
    const ass = await (await fetch(url)).text();
    expect(ass).toContain("IBM Plex Sans Arabic");
    expect(ass).toContain("مرحبا");
  }, 60_000);

  it("composes a 1080x1920 reel with scenes, zoom, b-roll, captions and titles, then delivers it to the app", async () => {
    // b-roll: serve the png through a signed link of an asset, imported like Claude would.
    const png = path.join(dir, "broll.png");
    fs.copyFileSync(png, png + ".tmp");
    const imported = await ctx.studio.addAsset({ project_id: projectId, kind: "image", file: png + ".tmp", ext: "png" });
    const job = await call("compose_reel", {
      base_media_id: recordingId, project_id: projectId, title: "ريل تجريبي", resolution: "1080x1920",
      scenes: [
        { start: 0, end: 1.6, zoom: "in" },
        { start: 2.4, end: 4.1, layout: "fit_blur", overlay_asset_id: imported.id },
        { start: 5.1, end: 7, zoom: "punch" },
      ],
      text_overlays: [{ text: "كيف تزيد إنتاجيتك؟", start: 0, end: 1.5, style: "title" }],
    });
    const out = await waitJob(job);
    expect(out.captions).toBeGreaterThan(0);
    const file = path.join(dir, "data/files/assets", out.asset.id + ".mp4");
    const info = await probe({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" }, file);
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1920);
    expect(info.hasAudio).toBe(true);
    expect(Math.abs(info.duration - 5.2)).toBeLessThan(0.2);
    // Save a frame so a human can check the Arabic captions.
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-ss", "0.9", "-i", file, "-frames:v", "1", "-vf", "scale=540:-2", path.join(os.tmpdir(), "nova-reel-frame.jpg")]);

    const reel = await call("submit_reel", { asset_id: out.asset.id, title: "ريل تجريبي", caption: "#ذكاء_اصطناعي" });
    expect(reel.status).toBe("delivered");
    const sync = await (await api("/sync")).json();
    const r = sync.reels.find((x: any) => x.id === reel.id);
    expect(r.download.url).toContain("/files/assets/");
    expect((await fetch(r.download.url, { method: "HEAD" })).status).toBe(200);
    const assets = await call("get_project_assets", { project_id: projectId });
    expect(assets.project.status).toBe("review");
    expect(assets.reels.length).toBe(1);
    const st = await call("update_project_status", { project_id: projectId, status: "published" });
    expect(st.status).toBe("published");
  }, 300_000);

  it("uses whisper.cpp output when the speech model is installed", async () => {
    const { parseWhisperJson } = await import("../src/media/transcribe.js");
    execFileSync(fake, ["-of", path.join(dir, "w")]);
    const r = parseWhisperJson(JSON.parse(fs.readFileSync(path.join(dir, "w.json"), "utf8")), "ar");
    expect(r.words.map((w) => w.text)).toEqual(["مرحبا", "بكم.", "اليوم", "سنتحدث"]);
    expect(r.words[2].start).toBeCloseTo(2.6);
  });
});
