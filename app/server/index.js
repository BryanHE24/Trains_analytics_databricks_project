import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applySecurityHeaders,
  createTrainPerformanceHandler,
  writeLog,
} from "./train-performance-handler.js";

const DEFAULT_PORT = 8000;
const BIND_HOST = "0.0.0.0";
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = path.resolve(SERVER_DIR, "..", "dist");

function securityHeaders(_req, res, next) {
  applySecurityHeaders(res);
  next();
}

export function createApp(options = {}) {
  const trainPerformanceHandler = createTrainPerformanceHandler(options);

  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);

  app.get("/api/train-performance", trainPerformanceHandler);

  const distDir = options.distDir ?? DEFAULT_DIST_DIR;
  const indexHtmlPath = path.join(distDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(distDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api")) {
        return next();
      }
      return res.sendFile(indexHtmlPath);
    });
  }

  return app;
}

const currentFile = fileURLToPath(import.meta.url);
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";

if (currentFile === entryFile) {
  const port = Number(
    process.env.DATABRICKS_APP_PORT || process.env.PORT || DEFAULT_PORT
  );
  const app = createApp();

  app.listen(port, BIND_HOST, () => {
    writeLog(process.stdout, {
      level: "info",
      event: "server_started",
      host: BIND_HOST,
      port,
    });
  });
}
