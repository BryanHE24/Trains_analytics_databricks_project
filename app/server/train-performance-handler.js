import {
  createDatabricksSqlClient,
  DatabricksQueryError,
} from "./databricks-sql.js";

export function writeLog(stream, payload) {
  stream.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), ...payload })}\n`
  );
}

export function applySecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

export function createTrainPerformanceHandler(options = {}) {
  const client = options.sqlClient ?? createDatabricksSqlClient();
  const fetchTrips =
    options.fetchTrips ?? (() => client.fetchTrainPerformance());

  return async function trainPerformanceHandler(req, res) {
    applySecurityHeaders(res);
    res.setHeader("Cache-Control", "no-store");

    if (req?.method && req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Only GET requests are supported for /api/train-performance.",
        },
      });
    }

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
  };
}
