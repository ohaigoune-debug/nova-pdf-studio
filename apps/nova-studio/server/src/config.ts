import path from "node:path";

/**
 * All configuration comes from the environment. No secret is ever hard-coded.
 * See `.env.example` for the full list.
 */
export interface Config {
  port: number;
  host: string;
  /** Public HTTPS origin, e.g. https://studio.madrasadz.com (no trailing slash). */
  publicUrl: string;
  dataDir: string;
  /** HMAC secret for signed download URLs. */
  signingSecret: string;
  /** Password the owner types on the OAuth consent page when connecting Claude. */
  ownerPassword: string;
  /** Bearer token the iPhone/iPad app uses (shown once by setup.sh). */
  appToken: string;
  /** Lifetime of signed download links in seconds. */
  signedUrlTtl: number;
  accessTokenTtl: number;
  refreshTokenTtl: number;
  maxChunkBytes: number;
  jobConcurrency: number;
  ffmpegPath: string;
  ffprobePath: string;
  whisperBin: string;
  whisperModel: string;
  whisperThreads: number;
  fontsDir: string;
  /** Hosts Claude may import assets from (comma separated). Empty = any https host. */
  importAllowHosts: string[];
}

function required(name: string, env: NodeJS.ProcessEnv): string {
  const v = env[name];
  if (!v || v.trim() === "") throw new Error(`Missing required environment variable ${name}`);
  return v.trim();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const signingSecret = required("SIGNING_SECRET", env);
  const ownerPassword = required("OWNER_PASSWORD", env);
  const appToken = required("APP_TOKEN", env);
  if (appToken.length < 32) throw new Error("APP_TOKEN must be at least 32 characters");
  if (signingSecret.length < 32) throw new Error("SIGNING_SECRET must be at least 32 characters");
  if (ownerPassword.length < 12) throw new Error("OWNER_PASSWORD must be at least 12 characters");
  const publicUrl = required("PUBLIC_URL", env).replace(/\/+$/, "");
  return {
    port: Number(env.PORT ?? 8788),
    host: env.HOST ?? "0.0.0.0",
    publicUrl,
    dataDir: path.resolve(env.DATA_DIR ?? "./data"),
    signingSecret,
    ownerPassword,
    appToken,
    signedUrlTtl: Number(env.SIGNED_URL_TTL ?? 3600),
    accessTokenTtl: Number(env.ACCESS_TOKEN_TTL ?? 3600),
    refreshTokenTtl: Number(env.REFRESH_TOKEN_TTL ?? 60 * 60 * 24 * 60),
    maxChunkBytes: Number(env.MAX_CHUNK_BYTES ?? 32 * 1024 * 1024),
    jobConcurrency: Number(env.JOB_CONCURRENCY ?? 2),
    ffmpegPath: env.FFMPEG_PATH ?? "ffmpeg",
    ffprobePath: env.FFPROBE_PATH ?? "ffprobe",
    whisperBin: env.WHISPER_BIN ?? "whisper-cli",
    whisperModel: env.WHISPER_MODEL ?? "/models/ggml-large-v3-turbo.bin",
    whisperThreads: Number(env.WHISPER_THREADS ?? 8),
    fontsDir: path.resolve(env.FONTS_DIR ?? "./fonts"),
    importAllowHosts: (env.IMPORT_ALLOW_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}
