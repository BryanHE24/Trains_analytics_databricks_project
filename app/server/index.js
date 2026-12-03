import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabricksSqlClient,
  DatabricksQueryError,
} from "./databricks-sql.js";

const DEFAULT_PORT = 8000;
const BIND_HOST = "0.0.0.0";
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = path.resolve(SERVER_DIR, "..", "dist");

function writeLog(stream, payload) {
  stream.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...payload })}\n`);
}

function securityHeaders(_req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
}

export function createApp(options = {}) {
  const client = options.sqlClient ?? createDatabricksSqlClient();
  const fetchTrips =
    options.fetchTrips ?? (() => client.fetchTrainPerformance());

  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);

  app.get("/api/train-performance", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");

    try {
      const trips = await fetchTrips();
      return res.status(200).json({
        source: "gold",
        trips,
      });
    } catch (error) {
      if (error instanceof DatabricksQueryError) {
        writeLog(process.stderr, {
          level: "error",
          event: "train_performance_query_failed",
          code: error.code,
          statusCode: error.statusCode,
          message: error.message,
        });
        return res.status(error.statusCode).json({
          error: {
            code: error.code,
            message: error.message,
          },
        });
      }

      writeLog(process.stderr, {
        level: "error",
        event: "train_performance_unexpected_error",
        code: "INTERNAL_SERVER_ERROR",
      });
      return res.status(500).json({
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Unexpected error while loading train service performance.",
        },
      });
    }
  });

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
