import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Config } from "./config.js";

export type Bucket = "recordings" | "assets" | "uploads" | "tmp";

/** Local disk storage with HMAC-signed, expiring download links. */
export class Storage {
  constructor(private cfg: Config) {
    for (const b of ["recordings", "assets", "uploads", "tmp"] as Bucket[]) {
      fs.mkdirSync(this.dir(b), { recursive: true });
    }
  }

  dir(bucket: Bucket): string {
    return path.join(this.cfg.dataDir, "files", bucket);
  }

  /** Resolve a stored file name safely (no path traversal). */
  path(bucket: Bucket, fileName: string): string {
    const base = path.basename(fileName);
    if (base !== fileName || base.startsWith(".")) throw new Error("Invalid file name");
    return path.join(this.dir(bucket), base);
  }

  sign(bucket: Bucket, fileName: string, ttlSeconds = this.cfg.signedUrlTtl, downloadName?: string) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.signature(bucket, fileName, exp);
    const q = new URLSearchParams({ exp: String(exp), sig });
    if (downloadName) q.set("name", downloadName);
    return {
      url: `${this.cfg.publicUrl}/files/${bucket}/${encodeURIComponent(fileName)}?${q}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  verify(bucket: string, fileName: string, exp: string, sig: string): boolean {
    const e = Number(exp);
    if (!Number.isFinite(e) || e < Math.floor(Date.now() / 1000)) return false;
    if (bucket !== "recordings" && bucket !== "assets") return false;
    const expected = this.signature(bucket as Bucket, fileName, e);
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private signature(bucket: Bucket, fileName: string, exp: number) {
    return crypto
      .createHmac("sha256", this.cfg.signingSecret)
      .update(`${bucket}/${fileName}:${exp}`)
      .digest("base64url");
  }
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
}

export const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ass: "text/x-ssa",
  srt: "application/x-subrip",
  vtt: "text/vtt",
  json: "application/json",
};

export const mimeFor = (ext: string) => MIME[ext.toLowerCase().replace(/^\./, "")] ?? "application/octet-stream";
