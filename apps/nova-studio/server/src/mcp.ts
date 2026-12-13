import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Studio, recordingView, PROJECT_STATUSES } from "./studio.js";
import { countWords, estimateSeconds } from "./db.js";

const INSTRUCTIONS = `Nova Studio is Dr. Haiqoun Osama's recording studio app (iPhone/iPad) for Arabic educational reels and voice-overs.
Workflow:
1) create_project, then create_script (Arabic, fully written for reading on a teleprompter; set target_duration_seconds, e.g. 30/60/90).
   The script appears in the app at the next sync; the owner records takes and approves one.
2) list_recordings(script_id, approved_only=true) → the approved take. get_transcript(media_id) starts word-level transcription if needed.
3) Editing runs on the server as background jobs: remove_silence, enhance_audio, transcribe_recording, generate_subtitles,
   import_asset_from_url (b-roll images/clips/music), compose_reel (9:16, 1080x1920 or 2160x3840, scenes, zooms, b-roll, burnt Arabic captions, text overlays).
   Every processing tool returns a job: poll get_job_status(job_id, wait_seconds=45) until status is succeeded/failed.
   Originals are never modified; each step creates a new asset.
4) submit_reel(asset_id, title, caption) delivers the final video to the app's library; update_project_status as you go.
You plan the creative structure (scenes, hooks, overlays); the tools execute the edit. Never invent recording ids — list them.
Do not change colours or grade the footage.`;

const json = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 2) }] });

export function createMcpServer(studio: Studio): McpServer {
  const server = new McpServer({ name: "nova-studio", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  const ro = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const rw = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool("create_project", {
    title: "Create project",
    description: "Create a production project (one reel or a series). Returns the project with its id.",
    inputSchema: { title: z.string().min(1).max(200), description: z.string().max(4000).optional() },
    annotations: rw,
  }, async ({ title, description }) => json(studio.createProject(title, description ?? "")));

  server.registerTool("list_projects", {
    title: "List projects",
    description: "List projects with their status and counts of scripts, recordings and reels.",
    inputSchema: { status: z.enum(PROJECT_STATUSES).optional() },
    annotations: ro,
  }, async ({ status }) => json(studio.listProjects(status)));

  server.registerTool("update_project_status", {
    title: "Update project status",
    description: `Set a project's status: ${PROJECT_STATUSES.join(", ")}. Optional note replaces the project description.`,
    inputSchema: { project_id: z.string(), status: z.enum(PROJECT_STATUSES), note: z.string().max(4000).optional() },
    annotations: rw,
  }, async ({ project_id, status, note }) => json(studio.updateProjectStatus(project_id, status, note)));

  server.registerTool("create_script", {
    title: "Send a script to the app",
    description: "Create a teleprompter script. It appears in the Nova Studio app at the next sync. Write the body exactly as it should be read aloud (paragraphs separated by blank lines).",
    inputSchema: {
      title: z.string().min(1).max(200),
      body: z.string().min(1).max(100_000),
      project_id: z.string().optional(),
      target_duration_seconds: z.number().min(5).max(3600).optional().describe("Desired reading time; the app computes the scroll speed from it."),
      notes: z.string().max(4000).optional().describe("Direction for the presenter (tone, gestures). Not shown on the teleprompter."),
    },
    annotations: rw,
  }, async (a) => {
    const s = studio.upsertScript({ title: a.title, body: a.body, project_id: a.project_id, target_duration: a.target_duration_seconds, notes: a.notes, source: "claude" });
    return json({ ...s, hint: `≈${countWords(a.body)} words, about ${estimateSeconds(a.body)} s at a natural Arabic pace.` });
  });

  server.registerTool("update_script", {
    title: "Update a script",
    description: "Edit a script's text, title, notes, target duration or project. The app picks up the new version at the next sync.",
    inputSchema: {
      script_id: z.string(),
      title: z.string().min(1).max(200).optional(),
      body: z.string().min(1).max(100_000).optional(),
      notes: z.string().max(4000).optional(),
      target_duration_seconds: z.number().min(5).max(3600).nullable().optional(),
      project_id: z.string().nullable().optional(),
    },
    annotations: rw,
  }, async (a) => json(studio.updateScript(a.script_id, {
    title: a.title, body: a.body, notes: a.notes, target_duration: a.target_duration_seconds, project_id: a.project_id,
  })));

  server.registerTool("list_scripts", {
    title: "List scripts",
    description: "List scripts (optionally in one project or matching a search query).",
    inputSchema: { project_id: z.string().optional(), query: z.string().optional() },
    annotations: ro,
  }, async (a) => json(studio.listScripts(a).map(({ body, ...rest }) => ({ ...rest, preview: body.slice(0, 160) }))));

  server.registerTool("get_script", {
    title: "Get a script",
    description: "Full script text with its recorded takes.",
    inputSchema: { script_id: z.string() },
    annotations: ro,
  }, async ({ script_id }) => json(studio.getScript(script_id)));

  server.registerTool("list_recordings", {
    title: "List recordings",
    description: "Uploaded takes (audio or video). Filter by script or project; approved_only returns the take the owner approved.",
    inputSchema: { script_id: z.string().optional(), project_id: z.string().optional(), approved_only: z.boolean().optional() },
    annotations: ro,
  }, async (a) => json(studio.listRecordings(a)));

  server.registerTool("get_recording_metadata", {
    title: "Recording metadata",
    description: "Duration, format, resolution, size, take number, approval and device metadata of a recording, plus whether a transcript exists.",
    inputSchema: { recording_id: z.string() },
    annotations: ro,
  }, async ({ recording_id }) => {
    const r = recordingView(studio.getRecording(recording_id));
    const t = studio.getTranscript(recording_id);
    return json({ ...r, has_transcript: !!t, script: r.script_id ? studio.listScripts({ include_deleted: true }).find((s) => s.id === r.script_id) : null });
  });

  server.registerTool("get_recording_download_url", {
    title: "Recording download link",
    description: "Temporary signed HTTPS link to the original recording file (no base64). Default validity 60 minutes.",
    inputSchema: { recording_id: z.string(), expires_minutes: z.number().min(5).max(1440).optional() },
    annotations: ro,
  }, async ({ recording_id, expires_minutes }) => json(studio.downloadUrl("recording", recording_id, (expires_minutes ?? 60) * 60)));

  server.registerTool("get_asset_download_url", {
    title: "Asset download link",
    description: "Temporary signed link to a processed asset (cut, enhanced, subtitles, render).",
    inputSchema: { asset_id: z.string(), expires_minutes: z.number().min(5).max(1440).optional() },
    annotations: ro,
  }, async ({ asset_id, expires_minutes }) => json(studio.downloadUrl("asset", asset_id, (expires_minutes ?? 60) * 60)));

  server.registerTool("get_transcript", {
    title: "Get transcript with timings",
    description: "Word-level transcript of a recording or asset. If none exists yet and start_if_missing is true (default), starts a transcription job and returns it.",
    inputSchema: { media_id: z.string(), start_if_missing: z.boolean().optional() },
    annotations: rw,
  }, async ({ media_id, start_if_missing }) => {
    const t = studio.getTranscript(media_id);
    if (t) return json(t);
    const derived = studio.wordsFor(media_id);
    if (derived) return json({ media_id, derived_from_parent: true, words: derived, text: derived.map((w) => w.text).join(" ") });
    if (start_if_missing === false) return json({ media_id, transcript: null });
    return json({ media_id, transcript: null, job: studio.enqueue("transcribe", { media_id }) });
  });

  server.registerTool("get_project_assets", {
    title: "Project assets",
    description: "Everything in a project: scripts, recordings, processed assets, subtitles, renders and delivered reels.",
    inputSchema: { project_id: z.string() },
    annotations: ro,
  }, async ({ project_id }) => json(studio.projectAssets(project_id)));

  server.registerTool("submit_reel", {
    title: "Deliver final reel to the app",
    description: "Publish a rendered video asset (from compose_reel) to the app's Reels library. Sets the project to review.",
    inputSchema: { asset_id: z.string(), title: z.string().min(1).max(200), caption: z.string().max(4000).optional(), project_id: z.string().optional() },
    annotations: rw,
  }, async (a) => json(studio.submitReel(a)));

  // ───────────── processing (background jobs) ─────────────
  server.registerTool("remove_silence", {
    title: "Remove silences",
    description: "Cut pauses longer than min_silence_seconds from a recording/asset. Creates a new asset; the original is kept.",
    inputSchema: {
      media_id: z.string(),
      noise_db: z.number().min(-70).max(-10).optional().describe("Silence threshold, default -35 dB"),
      min_silence_seconds: z.number().min(0.15).max(5).optional().describe("Default 0.45"),
      padding_seconds: z.number().min(0).max(0.5).optional().describe("Breathing room kept around speech, default 0.12"),
    },
    annotations: rw,
  }, async (a) => json(studio.enqueue("remove_silence", { media_id: a.media_id, noise_db: a.noise_db, min_silence: a.min_silence_seconds, padding: a.padding_seconds })));

  server.registerTool("enhance_audio", {
    title: "Enhance voice",
    description: "High-pass, denoise, compression and -14 LUFS loudness. Video stream is copied untouched (no colour change). New asset.",
    inputSchema: { media_id: z.string(), format: z.enum(["wav", "m4a"]).optional().describe("For audio-only input") },
    annotations: rw,
  }, async (a) => json(studio.enqueue("enhance_audio", a)));

  server.registerTool("transcribe_recording", {
    title: "Extract timings (transcribe)",
    description: "Word-level Arabic transcription with timestamps. Uses the server's local speech model; if unavailable (or mode='script'), aligns the known script text to the detected speech.",
    inputSchema: {
      media_id: z.string(),
      language: z.string().optional().describe("Default ar"),
      mode: z.enum(["auto", "script"]).optional(),
      script_text: z.string().optional().describe("Text to align when the recording has no linked script"),
    },
    annotations: rw,
  }, async (a) => json(studio.enqueue("transcribe", a)));

  server.registerTool("generate_subtitles", {
    title: "Arabic subtitles",
    description: "Build synchronized Arabic subtitles (ASS with word highlight + SRT) from the transcript.",
    inputSchema: {
      media_id: z.string(),
      resolution: z.enum(["1080x1920", "2160x3840"]).optional(),
      highlight_words: z.boolean().optional(),
      max_words: z.number().min(1).max(10).optional(),
    },
    annotations: rw,
  }, async (a) => json(studio.enqueue("generate_subtitles", {
    media_id: a.media_id, resolution: a.resolution, style: { highlightWords: a.highlight_words, maxWords: a.max_words },
  })));

  server.registerTool("import_asset_from_url", {
    title: "Import image / clip / music",
    description: "Download a public https image (png/jpg/webp), video (mp4/mov) or audio (mp3/wav/m4a) into a project for use as b-roll or music.",
    inputSchema: { url: z.string().url(), project_id: z.string().optional(), kind: z.enum(["auto", "music"]).optional(), label: z.string().optional() },
    annotations: { ...rw, openWorldHint: true },
  }, async (a) => json(studio.enqueue("import_asset", a)));

  const scene = z.object({
    start: z.number().min(0).describe("Start time in the base media (s)"),
    end: z.number().min(0).describe("End time in the base media (s)"),
    layout: z.enum(["fill", "fit_blur"]).optional().describe("fill = crop to 9:16; fit_blur = whole frame over a blurred copy"),
    zoom: z.enum(["none", "in", "out", "punch"]).optional(),
    overlay_asset_id: z.string().optional().describe("Image or clip shown full-screen during this scene (the voice continues)"),
    overlay_offset: z.number().min(0).optional(),
  });

  server.registerTool("compose_reel", {
    title: "Compose & render a 9:16 reel",
    description: "Render a vertical reel from a base recording/asset: ordered scenes (cuts), zooms, b-roll overlays, burnt-in synchronized Arabic captions, text overlays (titles/badges), optional music. Output 1080x1920 or 2160x3840 MP4 as a new asset. Colours are never graded.",
    inputSchema: {
      base_media_id: z.string(),
      project_id: z.string().optional(),
      title: z.string().optional(),
      resolution: z.enum(["1080x1920", "2160x3840"]).optional(),
      scenes: z.array(scene).max(200).optional().describe("Omit to use the whole base media"),
      captions: z.boolean().optional().describe("Burn captions from the transcript (default true)"),
      caption_style: z.object({ highlightWords: z.boolean().optional(), maxWords: z.number().optional(), sizeRatio: z.number().optional(), bottomRatio: z.number().optional() }).optional(),
      text_overlays: z.array(z.object({
        text: z.string(), start: z.number(), end: z.number(),
        position: z.enum(["top", "center", "bottom"]).optional(), style: z.enum(["title", "badge", "plain"]).optional(),
      })).max(100).optional().describe("Times are in the final reel timeline"),
      music_asset_id: z.string().optional(),
      music_volume: z.number().min(0).max(1).optional(),
      background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Background for audio-only bases"),
    },
    annotations: rw,
  }, async (a) => json(studio.enqueue("compose_reel", a)));

  server.registerTool("get_job_status", {
    title: "Job status",
    description: "Status of a processing job (queued/running/succeeded/failed) with its output. wait_seconds (≤50) waits for completion before answering.",
    inputSchema: { job_id: z.string(), wait_seconds: z.number().min(0).max(50).optional() },
    annotations: ro,
  }, async ({ job_id, wait_seconds }) => {
    const until = Date.now() + (wait_seconds ?? 0) * 1000;
    let j = studio.getJob(job_id);
    while ((j.status === "queued" || j.status === "running") && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1000));
      j = studio.getJob(job_id);
    }
    return json(j);
  });

  return server;
}
