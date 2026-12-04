import test from "node:test";
import assert from "node:assert/strict";
import {
  createDatabricksSqlClient,
  DatabricksQueryError,
  GOLD_TRAIN_PERFORMANCE_QUERY,
  mapRowsToTrips,
  normalizeHost,
} from "../server/databricks-sql.js";
import { createApp } from "../server/index.js";
import { createTrainPerformanceHandler } from "../server/train-performance-handler.js";
import vercelHandler from "../api/train-performance.js";

const SAMPLE_ENV = {
  DATABRICKS_HOST: "adb-1234567890.12.azuredatabricks.net",
  DATABRICKS_CLIENT_ID: "sp-client-id-123",
  DATABRICKS_CLIENT_SECRET: "super-secret-value-xyz",
  DATABRICKS_WAREHOUSE_ID: "wh-abc123",
};

const GOLD_SCHEMA_COLUMNS = [
  { name: "trip_id", type_name: "INT", position: 0 },
  { name: "route_name", type_name: "STRING", position: 1 },
  { name: "service_date", type_name: "DATE", position: 2 },
  { name: "performance_status", type_name: "STRING", position: 3 },
  { name: "delay_minutes", type_name: "DOUBLE", position: 4 },
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function withServer(app, run) {
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test("normalizeHost adds https scheme and strips trailing slashes", () => {
  assert.equal(
    normalizeHost("adb-123.azuredatabricks.net/"),
    "https://adb-123.azuredatabricks.net"
  );
  assert.equal(
    normalizeHost("https://dbc-abc.cloud.databricks.com///"),
    "https://dbc-abc.cloud.databricks.com"
  );
});

test("mapRowsToTrips formats YYYY-MM-DD dates, keeps numeric delays numeric, and preserves null delays", () => {
  const trips = mapRowsToTrips(
    [
      ["101", "San Jose - Cartago", "2026-12-01", "on_time", "0"],
      ["102", "San Jose - Heredia", "2026-12-01T00:00:00Z", "late", "12.5"],
      ["103", "San Jose - Alajuela", "2026-12-02", "canceled", null],
      ["104", "San Jose - Belen", "2026-12-02", "in_progress", null],
    ],
    GOLD_SCHEMA_COLUMNS
  );

  assert.deepEqual(trips, [
    {
      trip_id: 101,
      route_name: "San Jose - Cartago",
      service_date: "2026-12-01",
      performance_status: "on_time",
      delay_minutes: 0,
    },
    {
      trip_id: 102,
      route_name: "San Jose - Heredia",
      service_date: "2026-12-01",
      performance_status: "late",
      delay_minutes: 12.5,
    },
    {
      trip_id: 103,
      route_name: "San Jose - Alajuela",
      service_date: "2026-12-02",
      performance_status: "canceled",
      delay_minutes: null,
    },
    {
      trip_id: 104,
      route_name: "San Jose - Belen",
      service_date: "2026-12-02",
      performance_status: "in_progress",
      delay_minutes: null,
    },
  ]);
});

test("SQL client polls PENDING/RUNNING statements, fetches multiple result chunks, and caches OAuth token across live reads", async () => {
  const calls = [];
  let tokenCount = 0;
  let statementPollStep = 0;

  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers });

    if (url.endsWith("/oidc/v1/token")) {
      tokenCount += 1;
      assert.match(String(init.body), /scope=sql%3Aread%3Arestricted-query/);
      return jsonResponse({
        access_token: `oauth-token-${tokenCount}`,
        expires_in: 3600,
        token_type: "Bearer",
      });
    }

    if (url.endsWith("/api/2.0/sql/statements") && init.method === "POST") {
      const parsedBody = JSON.parse(init.body);
      assert.equal(parsedBody.warehouse_id, SAMPLE_ENV.DATABRICKS_WAREHOUSE_ID);
      assert.equal(parsedBody.statement, GOLD_TRAIN_PERFORMANCE_QUERY);
      assert.equal(parsedBody.disposition, "INLINE");
      assert.equal(parsedBody.format, "JSON_ARRAY");

      statementPollStep = 0;
      return jsonResponse({
        statement_id: "stmt-001",
        status: { state: "PENDING" },
      });
    }

    if (url.endsWith("/api/2.0/sql/statements/stmt-001")) {
      statementPollStep += 1;
      if (statementPollStep === 1) {
        return jsonResponse({
          statement_id: "stmt-001",
          status: { state: "RUNNING" },
        });
      }
      return jsonResponse({
        statement_id: "stmt-001",
        status: { state: "SUCCEEDED" },
        manifest: {
          format: "JSON_ARRAY",
          total_chunk_count: 2,
          total_row_count: 3,
          truncated: false,
          schema: { columns: GOLD_SCHEMA_COLUMNS },
        },
        result: {
          chunk_index: 0,
          next_chunk_index: 1,
          next_chunk_internal_link:
            "/api/2.0/sql/statements/stmt-001/result/chunks/1",
          data_array: [
            ["1", "San Jose - Cartago", "2026-12-01", "on_time", "2"],
            ["2", "San Jose - Heredia", "2026-12-01", "late", "9.5"],
          ],
        },
      });
    }

    if (url.endsWith("/api/2.0/sql/statements/stmt-001/result/chunks/1")) {
      return jsonResponse({
        chunk_index: 1,
        data_array: [
          ["3", "San Jose - Alajuela", "2026-12-02", "canceled", null],
        ],
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const client = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: mockFetch,
    sleep: async () => {},
    pollIntervalMs: 1,
  });

  const firstRun = await client.fetchTrainPerformance();
  const secondRun = await client.fetchTrainPerformance();

  assert.equal(firstRun.length, 3);
  assert.equal(firstRun[1].delay_minutes, 9.5);
  assert.equal(firstRun[2].delay_minutes, null);
  assert.deepEqual(secondRun, firstRun);

  // OAuth token cached, but SQL statement executed fresh on each request
  assert.equal(tokenCount, 1);
  const sqlPosts = calls.filter(
    (c) => c.url.endsWith("/api/2.0/sql/statements") && c.method === "POST"
  );
  assert.equal(sqlPosts.length, 2);
});

test("SQL client returns an empty array when Gold table has 0 rows", async () => {
  const mockFetch = async (url) => {
    if (url.endsWith("/oidc/v1/token")) {
      return jsonResponse({ access_token: "tok", expires_in: 3600 });
    }
    return jsonResponse({
      statement_id: "stmt-empty",
      status: { state: "SUCCEEDED" },
      manifest: {
        format: "JSON_ARRAY",
        total_chunk_count: 0,
        total_row_count: 0,
        truncated: false,
        schema: { columns: GOLD_SCHEMA_COLUMNS },
      },
      result: {},
    });
  };

  const client = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: mockFetch,
  });

  const trips = await client.fetchTrainPerformance();
  assert.deepEqual(trips, []);
});

test("SQL client refreshes cached OAuth token once on 401 and succeeds", async () => {
  let tokenCount = 0;
  let sqlAttempts = 0;

  const mockFetch = async (url) => {
    if (url.endsWith("/oidc/v1/token")) {
      tokenCount += 1;
      return jsonResponse({
        access_token: `tok-${tokenCount}`,
        expires_in: 3600,
      });
    }
    sqlAttempts += 1;
    if (sqlAttempts === 1) {
      return jsonResponse({ message: "Token expired" }, 401);
    }
    return jsonResponse({
      statement_id: "stmt-retry",
      status: { state: "SUCCEEDED" },
      manifest: {
        total_chunk_count: 1,
        schema: { columns: GOLD_SCHEMA_COLUMNS },
      },
      result: {
        chunk_index: 0,
        data_array: [["10", "San Jose - Belen", "2026-12-03", "on_time", "0"]],
      },
    });
  };

  const client = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: mockFetch,
  });

  const trips = await client.fetchTrainPerformance();
  assert.equal(tokenCount, 2);
  assert.equal(sqlAttempts, 2);
  assert.equal(trips.length, 1);
  assert.equal(trips[0].delay_minutes, 0);
});

test("SQL client surfaces Databricks failures clearly without exposing credentials", async () => {
  const authFailClient = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: async () =>
      jsonResponse(
        {
          error: "invalid_client",
          error_description: `Bad secret ${SAMPLE_ENV.DATABRICKS_CLIENT_SECRET}`,
        },
        401
      ),
  });

  await assert.rejects(
    () => authFailClient.fetchTrainPerformance(),
    (error) => {
      assert.ok(error instanceof DatabricksQueryError);
      assert.equal(error.code, "DATABRICKS_AUTH_FAILED");
      assert.equal(error.statusCode, 502);
      assert.equal(
        error.message.includes(SAMPLE_ENV.DATABRICKS_CLIENT_SECRET),
        false
      );
      return true;
    }
  );

  const sqlFailClient = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: async (url) => {
      if (url.endsWith("/oidc/v1/token")) {
        return jsonResponse({ access_token: "secret-bearer", expires_in: 3600 });
      }
      return jsonResponse({
        statement_id: "stmt-denied",
        status: {
          state: "FAILED",
          error: {
            error_code: "PERMISSION_DENIED",
            message: "User does not have SELECT on table rail_analytics.gold.train_service_performance",
          },
        },
      });
    },
  });

  await assert.rejects(
    () => sqlFailClient.fetchTrainPerformance(),
    (error) => {
      assert.ok(error instanceof DatabricksQueryError);
      assert.equal(error.code, "DATABRICKS_SQL_FAILED");
      assert.match(error.message, /PERMISSION_DENIED/);
      assert.equal(error.message.includes("secret-bearer"), false);
      return true;
    }
  );
});

test("SQL client times out long-running polls and sends best-effort cancel", async () => {
  let cancelCalled = false;
  let currentTime = 1_000;

  const mockFetch = async (url) => {
    if (url.endsWith("/oidc/v1/token")) {
      return jsonResponse({ access_token: "tok", expires_in: 3600 });
    }
    if (url.endsWith("/cancel")) {
      cancelCalled = true;
      return jsonResponse({}, 200);
    }
    return jsonResponse({
      statement_id: "stmt-slow",
      status: { state: "PENDING" },
    });
  };

  const client = createDatabricksSqlClient({
    env: SAMPLE_ENV,
    fetch: mockFetch,
    now: () => currentTime,
    sleep: async () => {
      currentTime += 500;
    },
    pollIntervalMs: 500,
    maxPollMs: 1_000,
  });

  await assert.rejects(
    () => client.fetchTrainPerformance(),
    (error) => {
      assert.ok(error instanceof DatabricksQueryError);
      assert.equal(error.code, "DATABRICKS_QUERY_TIMEOUT");
      assert.equal(error.statusCode, 504);
      return true;
    }
  );
  assert.equal(cancelCalled, true);
});

test("Express GET /api/train-performance returns contract payload and security headers", async () => {
  const sampleTrips = [
    {
      trip_id: 1,
      route_name: "San Jose - Cartago",
      service_date: "2026-12-01",
      performance_status: "on_time",
      delay_minutes: 0,
    },
    {
      trip_id: 2,
      route_name: "San Jose - Alajuela",
      service_date: "2026-12-02",
      performance_status: "canceled",
      delay_minutes: null,
    },
  ];

  const app = createApp({
    fetchTrips: async () => sampleTrips,
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/train-performance`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(
      response.headers.get("referrer-policy"),
      "strict-origin-when-cross-origin"
    );
    assert.equal(response.headers.get("x-powered-by"), null);

    const payload = await response.json();
    assert.deepEqual(payload, {
      source: "gold",
      trips: sampleTrips,
    });
  });
});

test("Express GET /api/train-performance surfaces config and Databricks errors cleanly", async () => {
  const client = createDatabricksSqlClient({ env: {} });
  const app = createApp({ sqlClient: client });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/train-performance`);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("cache-control"), "no-store");

    const payload = await response.json();
    assert.equal(payload.error.code, "DATABRICKS_CONFIG_MISSING");
    assert.match(payload.error.message, /DATABRICKS_HOST/);
    assert.match(payload.error.message, /DATABRICKS_WAREHOUSE_ID/);
  });
});

function createMockVercelResponse() {
  const headers = new Map();
  let statusCode = 200;
  let body;
  return {
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
    get result() {
      return { statusCode, headers, body };
    },
  };
}

test("Shared Vercel Node.js handler returns Gold contract with security headers and rejects non-GET methods", async () => {
  const sampleTrips = [
    {
      trip_id: 105,
      route_name: "Central Line",
      service_date: "2026-12-01",
      performance_status: "late",
      delay_minutes: 12,
    },
  ];

  const handler = createTrainPerformanceHandler({
    fetchTrips: async () => sampleTrips,
  });

  const getRes = createMockVercelResponse();
  await handler({ method: "GET" }, getRes);
  assert.equal(getRes.result.statusCode, 200);
  assert.equal(getRes.result.headers.get("cache-control"), "no-store");
  assert.equal(getRes.result.headers.get("x-content-type-options"), "nosniff");
  assert.equal(getRes.result.headers.get("x-frame-options"), "DENY");
  assert.deepEqual(getRes.result.body, {
    source: "gold",
    trips: sampleTrips,
  });

  const postRes = createMockVercelResponse();
  await vercelHandler({ method: "POST" }, postRes);
  assert.equal(postRes.result.statusCode, 405);
  assert.equal(postRes.result.headers.get("allow"), "GET");
  assert.equal(postRes.result.headers.get("cache-control"), "no-store");
  assert.equal(postRes.result.body.error.code, "METHOD_NOT_ALLOWED");
});
