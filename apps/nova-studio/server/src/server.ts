import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const cfg = loadConfig();
const { app, db } = createApp(cfg);
const server = app.listen(cfg.port, cfg.host, () => {
  console.log(`Nova Studio server on ${cfg.host}:${cfg.port} — public ${cfg.publicUrl}`);
});
// Long uploads/downloads: don't cut slow mobile connections.
server.requestTimeout = 0;
server.headersTimeout = 120_000;
server.keepAliveTimeout = 65_000;

const stop = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
