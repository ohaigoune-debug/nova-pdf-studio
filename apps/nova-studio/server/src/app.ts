import express, { type Request, type Response, type NextFunction } from "express";
import path from "node:path";
import fs from "node:fs";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { DB } from "./db.js";
import { Storage, mimeFor } from "./storage.js";
import { Studio } from "./studio.js";
import { StudioOAuthProvider, SCOPE } from "./oauth.js";
import { createMcpServer } from "./mcp.js";
import { apiRouter } from "./routes/api.js";
import { privacyPage } from "./privacy.js";

export function createApp(cfg: Config) {
  const db = new DB(path.join(cfg.dataDir, "studio.db"));
  const storage = new Storage(cfg);
  const studio = new Studio(db, storage, cfg);
  const oauth = new StudioOAuthProvider(db, cfg);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Strict-Transport-Security": "max-age=31536000" });
    next();
  });

  app.get("/health", (_req, res) => res.json({ ok: true, service: "nova-studio", time: new Date().toISOString() }));
  app.get("/privacy", (_req, res) => res.type("html").send(privacyPage()));
  app.get("/", (_req, res) => res.type("text").send("Nova Studio server. MCP endpoint: /mcp"));

  // OAuth 2.1 for Claude (metadata, dynamic registration, authorize, token, revoke).
  const mcpUrl = new URL(cfg.publicUrl + "/mcp");
  app.use(mcpAuthRouter({
    provider: oauth,
    issuerUrl: new URL(cfg.publicUrl),
    resourceServerUrl: mcpUrl,
    scopesSupported: [SCOPE],
    resourceName: "Nova Studio",
  }));
  app.use(oauth.router());

  // MCP over Streamable HTTP (stateless: a fresh server per request, no sticky sessions needed).
  const bearer = requireBearerAuth({ verifier: oauth, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
  app.post("/mcp", bearer, express.json({ limit: "4mb" }), async (req: Request, res: Response) => {
    const server = createMcpServer(studio);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  const notAllowed = (_req: Request, res: Response) =>
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  app.get("/mcp", bearer, notAllowed);
  app.delete("/mcp", bearer, notAllowed);

  app.use("/api", apiRouter(studio));

  // Signed, expiring downloads (supports HTTP Range for streaming/resume).
  app.get("/files/:bucket/:name", (req, res) => {
    const { bucket, name } = req.params;
    const { exp, sig } = req.query as Record<string, string>;
    if (!storage.verify(bucket, name, exp, sig)) return res.status(403).json({ error: "invalid or expired link" });
    let file: string;
    try {
      file = storage.path(bucket as any, name);
    } catch {
      return res.status(400).end();
    }
    if (!fs.existsSync(file)) return res.status(404).end();
    const dl = typeof req.query.name === "string" ? req.query.name.replace(/[^\p{L}\p{N} ._-]/gu, "_") : undefined;
    if (dl) res.attachment(dl);
    res.type(mimeFor(path.extname(name)));
    res.set("Cache-Control", "private, max-age=300");
    res.sendFile(file, { acceptRanges: true, dotfiles: "deny" });
  });

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err?.status ?? (err?.type === "entity.too.large" ? 413 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? "internal error" : String(err?.message ?? err) });
  });

  studio.start();
  return { app, db, studio, storage, oauth };
}
