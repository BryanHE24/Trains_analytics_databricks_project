const GOLD_TABLE = "rail_analytics.gold.train_service_performance";

export const GOLD_TRAIN_PERFORMANCE_QUERY = [
  "SELECT",
  "  trip_id,",
  "  route_name,",
  "  service_date,",
  "  performance_status,",
  "  delay_minutes",
  `FROM ${GOLD_TABLE}`,
  "ORDER BY trip_id",
].join("\n");

const EXPECTED_COLUMNS = [
  "trip_id",
  "route_name",
  "service_date",
  "performance_status",
  "delay_minutes",
];

const NUMERIC_TYPE_NAMES = new Set([
  "BYTE",
  "SHORT",
  "INT",
  "LONG",
  "FLOAT",
  "DOUBLE",
  "DECIMAL",
]);

const DEFAULT_WAIT_TIMEOUT = "30s";
const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_MAX_POLL_MS = 90_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 35_000;
const TOKEN_REFRESH_BUFFER_MS = 60_000;
const MAX_ERROR_MESSAGE_LENGTH = 400;

export class DatabricksQueryError extends Error {
  constructor(code, message, statusCode = 502) {
    super(message);
    this.name = "DatabricksQueryError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function normalizeHost(rawHost) {
  const trimmed = String(rawHost ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new DatabricksQueryError(
      "DATABRICKS_CONFIG_MISSING",
      "DATABRICKS_HOST is not configured.",
      500
    );
  }

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new DatabricksQueryError(
      "DATABRICKS_CONFIG_INVALID",
      "DATABRICKS_HOST must be a valid Databricks workspace hostname or URL.",
      500
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new DatabricksQueryError(
      "DATABRICKS_CONFIG_INVALID",
      "DATABRICKS_HOST must use http or https.",
      500
    );
  }

  return `${parsed.protocol}//${parsed.host}`;
}

export function readDatabricksConfig(env = process.env) {
  const required = {
    DATABRICKS_HOST: env.DATABRICKS_HOST,
    DATABRICKS_CLIENT_ID: env.DATABRICKS_CLIENT_ID,
    DATABRICKS_CLIENT_SECRET: env.DATABRICKS_CLIENT_SECRET,
    DATABRICKS_WAREHOUSE_ID: env.DATABRICKS_WAREHOUSE_ID,
  };

  const missing = Object.entries(required)
    .filter(([, value]) => !String(value ?? "").trim())
    .map(([key]) => key);

  if (missing.length > 0) {
    throw new DatabricksQueryError(
      "DATABRICKS_CONFIG_MISSING",
      `Missing required Databricks configuration: ${missing.join(", ")}.`,
      500
    );
  }

  return {
    host: normalizeHost(required.DATABRICKS_HOST),
    clientId: String(required.DATABRICKS_CLIENT_ID).trim(),
    clientSecret: String(required.DATABRICKS_CLIENT_SECRET).trim(),
    warehouseId: String(required.DATABRICKS_WAREHOUSE_ID).trim(),
  };
}

function sanitizeMessage(rawMessage, secrets = []) {
  let cleaned = String(rawMessage ?? "").replace(/\s+/g, " ").trim();
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      cleaned = cleaned.split(secret).join("[REDACTED]");
    }
  }
  if (cleaned.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`;
  }
  return cleaned;
}

async function readResponseJson(response) {
  const text = await response.text();
  if (!text) {
    return { data: null, rawText: "" };
  }
  try {
    return { data: JSON.parse(text), rawText: text };
  } catch {
    return { data: null, rawText: text };
  }
}

function formatServiceDate(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) {
    throw new DatabricksQueryError(
      "DATABRICKS_INVALID_DATA",
      `Unexpected service_date value returned from Gold table: "${text}".`,
      502
    );
  }
  return match[1];
}

function parseDelayMinutes(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new DatabricksQueryError(
      "DATABRICKS_INVALID_DATA",
      "Non-numeric delay_minutes value returned from Gold table.",
      502
    );
  }
  return parsed;
}

function parseTripId(value, typeName) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return value;
  }
  const text = String(value).trim();
  const looksLikeInteger = /^-?\d+$/.test(text);
  if (NUMERIC_TYPE_NAMES.has(typeName) || looksLikeInteger) {
    const parsed = Number(text);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  return text;
}

function resolveColumnMap(schemaColumns) {
  const columns = Array.isArray(schemaColumns) ? schemaColumns : [];
  const byName = new Map();

  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i];
    if (col && typeof col.name === "string") {
      byName.set(col.name.toLowerCase(), {
        index: Number.isInteger(col.position) ? col.position : i,
        typeName: String(col.type_name ?? "").toUpperCase(),
      });
    }
  }

  return EXPECTED_COLUMNS.reduce((acc, colName, fallbackIndex) => {
    acc[colName] = byName.get(colName) ?? {
      index: fallbackIndex,
      typeName: "",
    };
    return acc;
  }, {});
}

export function mapRowsToTrips(rows, schemaColumns = []) {
  const columnMap = resolveColumnMap(schemaColumns);
  const safeRows = Array.isArray(rows) ? rows : [];

  return safeRows.map((row) => ({
    trip_id: parseTripId(
      row[columnMap.trip_id.index],
      columnMap.trip_id.typeName
    ),
    route_name:
      row[columnMap.route_name.index] === null ||
      row[columnMap.route_name.index] === undefined
        ? null
        : String(row[columnMap.route_name.index]),
    service_date: formatServiceDate(row[columnMap.service_date.index]),
    performance_status:
      row[columnMap.performance_status.index] === null ||
      row[columnMap.performance_status.index] === undefined
        ? null
        : String(row[columnMap.performance_status.index]),
    delay_minutes: parseDelayMinutes(row[columnMap.delay_minutes.index]),
  }));
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createDatabricksSqlClient(options = {}) {
  const env = options.env ?? process.env;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollMs = options.maxPollMs ?? DEFAULT_MAX_POLL_MS;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  let cachedToken = null;

  async function fetchWithTimeout(url, init, secrets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      return await fetchFn(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new DatabricksQueryError(
          "DATABRICKS_REQUEST_TIMEOUT",
          "Timed out while communicating with Databricks.",
          504
        );
      }
      const safeDetail = sanitizeMessage(error?.message, secrets);
      throw new DatabricksQueryError(
        "DATABRICKS_NETWORK_ERROR",
        `Failed to reach Databricks${safeDetail ? `: ${safeDetail}` : "."}`,
        502
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function getAccessToken(config, { forceRefresh = false } = {}) {
    if (
      !forceRefresh &&
      cachedToken &&
      now() < cachedToken.expiresAtMs - TOKEN_REFRESH_BUFFER_MS
    ) {
      return cachedToken.accessToken;
    }

    const credentials = Buffer.from(
      `${config.clientId}:${config.clientSecret}`
    ).toString("base64");
    const secrets = [config.clientSecret, credentials];

    const response = await fetchWithTimeout(
      `${config.host}/oidc/v1/token`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          scope: "sql:read:restricted-query",
        }).toString(),
      },
      secrets
    );

    const { data, rawText } = await readResponseJson(response);
    if (!response.ok || !data?.access_token) {
      const detail = sanitizeMessage(
        data?.error_description || data?.error || data?.message || rawText,
        secrets
      );
      throw new DatabricksQueryError(
        "DATABRICKS_AUTH_FAILED",
        `Databricks OAuth authentication failed (HTTP ${response.status})${
          detail ? `: ${detail}` : "."
        }`,
        502
      );
    }

    const expiresInSeconds = Number(data.expires_in) || 3600;
    cachedToken = {
      accessToken: data.access_token,
      expiresAtMs: now() + expiresInSeconds * 1000,
    };
    return cachedToken.accessToken;
  }

  async function authedRequest(config, path, init = {}) {
    let token = await getAccessToken(config);
    let response = await fetchWithTimeout(
      `${config.host}${path}`,
      {
        ...init,
        headers: {
          Accept: "application/json",
          ...(init.headers ?? {}),
          Authorization: `Bearer ${token}`,
        },
      },
      [config.clientSecret, token]
    );

    if (response.status === 401) {
      cachedToken = null;
      token = await getAccessToken(config, { forceRefresh: true });
      response = await fetchWithTimeout(
        `${config.host}${path}`,
        {
          ...init,
          headers: {
            Accept: "application/json",
            ...(init.headers ?? {}),
            Authorization: `Bearer ${token}`,
          },
        },
        [config.clientSecret, token]
      );
    }

    const { data, rawText } = await readResponseJson(response);
    if (!response.ok) {
      const detail = sanitizeMessage(
        data?.message || data?.error_code || rawText,
        [config.clientSecret, token]
      );
      const statusCode = response.status === 503 ? 503 : 502;
      throw new DatabricksQueryError(
        "DATABRICKS_SQL_API_ERROR",
        `Databricks SQL API returned HTTP ${response.status}${
          detail ? `: ${detail}` : "."
        }`,
        statusCode
      );
    }

    if (!data || typeof data !== "object") {
      throw new DatabricksQueryError(
        "DATABRICKS_SQL_API_ERROR",
        "Databricks SQL API returned an invalid JSON payload.",
        502
      );
    }

    return { data, token };
  }

  async function cancelStatementBestEffort(config, statementId) {
    if (!statementId) {
      return;
    }
    try {
      await authedRequest(
        config,
        `/api/2.0/sql/statements/${encodeURIComponent(statementId)}/cancel`,
        { method: "POST" }
      );
    } catch {
      // Best-effort cancellation on timeout; ignore secondary errors.
    }
  }

  async function waitForStatement(config, initialPayload) {
    let payload = initialPayload;
    const statementId = payload.statement_id;
    const deadlineMs = now() + maxPollMs;

    while (
      payload.status?.state === "PENDING" ||
      payload.status?.state === "RUNNING"
    ) {
      if (!statementId) {
        throw new DatabricksQueryError(
          "DATABRICKS_SQL_API_ERROR",
          "Databricks SQL statement is running but did not return a statement_id.",
          502
        );
      }
      if (now() >= deadlineMs) {
        await cancelStatementBestEffort(config, statementId);
        throw new DatabricksQueryError(
          "DATABRICKS_QUERY_TIMEOUT",
          "Databricks SQL query timed out while waiting for the SQL warehouse.",
          504
        );
      }
      await sleep(pollIntervalMs);
      const polled = await authedRequest(
        config,
        `/api/2.0/sql/statements/${encodeURIComponent(statementId)}`,
        { method: "GET" }
      );
      payload = polled.data;
    }

    const state = payload.status?.state;
    if (state !== "SUCCEEDED") {
      const sqlError = payload.status?.error;
      const errorCode = sqlError?.error_code ? `${sqlError.error_code}: ` : "";
      const detail = sanitizeMessage(sqlError?.message, [config.clientSecret]);
      throw new DatabricksQueryError(
        "DATABRICKS_SQL_FAILED",
        `Gold query ended with state ${state || "UNKNOWN"}${
          errorCode || detail ? ` (${errorCode}${detail})` : "."
        }`,
        502
      );
    }

    return payload;
  }

  async function collectAllRows(config, statementPayload) {
    if (statementPayload.manifest?.truncated === true) {
      throw new DatabricksQueryError(
        "DATABRICKS_RESULT_TRUNCATED",
        "Query result exceeded Databricks inline size limits.",
        502
      );
    }

    const statementId = statementPayload.statement_id;
    const totalChunkCount = Number(
      statementPayload.manifest?.total_chunk_count ?? 1
    );
    const allRows = [];
    const visitedChunks = new Set();

    let currentChunk = statementPayload.result ?? {};
    while (currentChunk) {
      const currentIndex = Number.isInteger(currentChunk.chunk_index)
        ? currentChunk.chunk_index
        : 0;
      visitedChunks.add(currentIndex);

      if (Array.isArray(currentChunk.data_array)) {
        allRows.push(...currentChunk.data_array);
      }

      const nextLink = currentChunk.next_chunk_internal_link;
      const nextIndex = currentChunk.next_chunk_index;

      let nextPath = null;
      if (typeof nextLink === "string" && nextLink.startsWith("/")) {
        nextPath = nextLink;
      } else if (
        Number.isInteger(nextIndex) &&
        nextIndex < totalChunkCount &&
        !visitedChunks.has(nextIndex) &&
        statementId
      ) {
        nextPath = `/api/2.0/sql/statements/${encodeURIComponent(
          statementId
        )}/result/chunks/${nextIndex}`;
      }

      if (!nextPath) {
        break;
      }
      if (Number.isInteger(nextIndex) && visitedChunks.has(nextIndex)) {
        break;
      }

      const chunkResponse = await authedRequest(config, nextPath, {
        method: "GET",
      });
      currentChunk = chunkResponse.data;
    }

    return allRows;
  }

  async function fetchTrainPerformance() {
    const config = readDatabricksConfig(env);

    const { data: initialPayload } = await authedRequest(
      config,
      "/api/2.0/sql/statements",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          warehouse_id: config.warehouseId,
          statement: GOLD_TRAIN_PERFORMANCE_QUERY,
          disposition: "INLINE",
          format: "JSON_ARRAY",
          wait_timeout: DEFAULT_WAIT_TIMEOUT,
          on_wait_timeout: "CONTINUE",
        }),
      }
    );

    const completedPayload = await waitForStatement(config, initialPayload);
    const rows = await collectAllRows(config, completedPayload);
    const schemaColumns = completedPayload.manifest?.schema?.columns ?? [];
    return mapRowsToTrips(rows, schemaColumns);
  }

  return {
    fetchTrainPerformance,
  };
}
