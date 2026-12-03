# Implementation Plan: Rail Analytics Databricks App (Live-Data-First)

> **Status:** Draft (Pending Stakeholder Approval)
> **Created:** 2026-12-03
> **Author:** ACE Architect
> **Target Repository:** `Trains_analytics_databricks_project` (`app/`)

---

## Overview

Build and deploy a small, read-only Databricks App in `app/` consisting of a plain JavaScript Express backend and a React dashboard backed exclusively by the live Unity Catalog Gold Delta table `rail_analytics.gold.train_service_performance`.

### Architectural Principles

- **Live Gold as the single source of truth:** No sample-data endpoint, no mock fallback, and no hardcoded row counts. Every request queries `rail_analytics.gold.train_service_performance` live.
- **Server-side Databricks App identity:** Express authenticates to the workspace SQL Warehouse using the Databricks App Service Principal's OAuth M2M credentials (`DATABRICKS_HOST`, `DATABRICKS_CLIENT_ID`, `DATABRICKS_CLIENT_SECRET`) and bound warehouse (`DATABRICKS_WAREHOUSE_ID` via `app.yaml`). Credentials never leave the server and are never committed to Git.
- **SQL Statement Execution REST API:** Express uses Node's built-in `fetch` against `POST /api/2.0/sql/statements` (with polling while a warehouse wakes up and multi-chunk retrieval if results span chunks), avoiding native Thrift/driver build issues and keeping the endpoint independent of row count.
- **Read-only & decoupled from Power BI:** The app exposes a single read-only data endpoint (`GET /api/train-performance`) with `Cache-Control: no-store` so browser refreshes always reflect the latest Gold state. Power BI continues reading the same Gold table independently.
- **Existing notebooks preserved:** [Notebooks/01_ingest_bronze.ipynb](../../Notebooks/01_ingest_bronze.ipynb), [Notebooks/02_transform_silver.ipynb](../../Notebooks/02_transform_silver.ipynb), and [Notebooks/03_build_gold.ipynb](../../Notebooks/03_build_gold.ipynb) are not modified.

### Gold Table & API Contract

Verified from [Notebooks/02_transform_silver.ipynb](../../Notebooks/02_transform_silver.ipynb) and [Notebooks/03_build_gold.ipynb](../../Notebooks/03_build_gold.ipynb):

| Gold Column | Type | Notes |
| --- | --- | --- |
| `trip_id` | Integer / String | Unique trip identifier (one row per trip) |
| `route_name` | String | Joined from `rail_analytics.bronze.routes` |
| `service_date` | Date (`YYYY-MM-DD`) | `CAST(scheduled_arrival AS DATE)` in `America/Costa_Rica` |
| `performance_status` | String | `on_time`, `late` (`delay_minutes > 5`), `canceled`, or `in_progress` |
| `delay_minutes` | Number or `null` | Non-negative minutes for completed trips; `null` for `canceled` / `in_progress` (must remain `null`) |

**Response shape (`GET /api/train-performance`):**

```json
{
  "source": "gold",
  "trips": [
    {
      "trip_id": 101,
      "route_name": "San Jose - Cartago",
      "service_date": "2026-12-01",
      "performance_status": "on_time",
      "delay_minutes": 2
    }
  ]
}
```

**Error shape (non-2xx, e.g. `500` / `502` / `503`):**

```json
{
  "error": {
    "code": "SQL_QUERY_FAILED",
    "message": "Clear, user-safe failure reason without exposing tokens or secrets."
  }
}
```

---

## Prerequisites

- [x] Bronze, Silver, and Gold pipelines verified in Databricks (`rail_analytics.gold.train_service_performance` exists and has data)
- [x] Gold schema verified from existing notebooks
- [ ] Databricks App created with a SQL Warehouse attached under resource key `sql-warehouse` (`CAN USE`)
- [ ] App Service Principal granted read-only Unity Catalog privileges:
  - `GRANT USE CATALOG ON CATALOG rail_analytics TO \`<app-sp-client-id>\`;`
  - `GRANT USE SCHEMA ON SCHEMA rail_analytics.gold TO \`<app-sp-client-id>\`;`
  - `GRANT SELECT ON TABLE rail_analytics.gold.train_service_performance TO \`<app-sp-client-id>\`;`
- [ ] Plan approved by stakeholder before entering EXECUTION mode

---

## Tasks

<task id="1">
  <name>Build and deploy read-only Express endpoint querying live Gold</name>
  <objective>
    Create a plain JavaScript Express server in app/ exposing GET /api/train-performance
    that authenticates with the Databricks App Service Principal (OAuth M2M), queries
    rail_analytics.gold.train_service_performance via the Databricks SQL Statement
    Execution API using the configured SQL warehouse, preserves null delays, handles any
    row count cleanly, surfaces query failures clearly, and is ready to deploy to
    Databricks Apps.
  </objective>
  <files>
    <create>.gitignore</create>
    <create>app/app.yaml</create>
    <create>app/package.json</create>
    <create>app/server/databricks-sql.js</create>
    <create>app/server/index.js</create>
    <create>app/test/train-performance.test.js</create>
  </files>
  <tests>
    <test>OAuth M2M token exchange uses DATABRICKS_HOST, DATABRICKS_CLIENT_ID, and DATABRICKS_CLIENT_SECRET and caches the token until near expiry</test>
    <test>SQL Statement Execution client executes read-only SELECT against rail_analytics.gold.train_service_performance, polls when status is PENDING or RUNNING, and collects all result chunks regardless of row count</test>
    <test>Row mapper preserves null delay_minutes, converts numeric delay_minutes cleanly, and handles 0 rows without error</test>
    <test>Missing configuration, OAuth failure, warehouse timeout, permission denied, and SQL FAILED/CANCELED responses return structured JSON errors with clear messages and never expose secrets or tokens</test>
    <test>GET /api/train-performance sets Cache-Control: no-store and standard security headers</test>
  </tests>
  <acceptance_criteria>
    <criterion>app/server/index.js listens on 0.0.0.0 and process.env.DATABRICKS_APP_PORT (fallback PORT or 8000)</criterion>
    <criterion>app/app.yaml binds DATABRICKS_WAREHOUSE_ID via valueFrom: "sql-warehouse" and starts the Express server</criterion>
    <criterion>GET /api/train-performance queries rail_analytics.gold.train_service_performance live with no sample or mock data fallback</criterion>
    <criterion>No secrets, tokens, or personal credentials exist in code, config, or API responses</criterion>
    <criterion>All unit tests in app/test/train-performance.test.js pass via npm test in app/</criterion>
    <criterion>Checkpoint 1: Deployed GET /api/train-performance output matches SELECT trip_id, route_name, service_date, performance_status, delay_minutes FROM rail_analytics.gold.train_service_performance ORDER BY trip_id row-for-row, including null delays</criterion>
  </acceptance_criteria>
  <complexity>M</complexity>
  <dependencies>None (Databricks App SQL warehouse resource + UC SELECT grants required for Checkpoint 1 deployment)</dependencies>
</task>

<task id="2">
  <name>Build React dashboard against GET /api/train-performance</name>
  <objective>
    Add a minimal React + Vite frontend inside app/ served by the same Express server
    and backed exclusively by GET /api/train-performance. Compute Total Trips and On-Time
    Rate among completed trips directly from the endpoint response, display a table of
    trip records preserving null delays, surface loading/empty/error states clearly, and
    deploy both together as one Databricks App.
  </objective>
  <files>
    <create>app/index.html</create>
    <create>app/vite.config.js</create>
    <create>app/src/main.jsx</create>
    <create>app/src/metrics.js</create>
    <create>app/src/App.jsx</create>
    <create>app/src/styles.css</create>
    <create>app/test/metrics.test.js</create>
    <modify>app/package.json</modify>
    <modify>app/server/index.js</modify>
  </files>
  <tests>
    <test>calculateMetrics computes totalTrips accurately for 0, 1, and N trip records</test>
    <test>calculateMetrics computes onTimeRate exclusively over completed trips (performance_status in ["on_time", "late"]), excluding canceled and in_progress trips</test>
    <test>calculateMetrics returns null onTimeRate (no NaN / divide-by-zero) when there are 0 completed trips</test>
    <test>Vite production build compiles cleanly into app/dist/ and Express serves both app/dist/ and GET /api/train-performance on the same port</test>
  </tests>
  <acceptance_criteria>
    <criterion>Dashboard fetches exclusively from GET /api/train-performance (same origin) and includes a Refresh action</criterion>
    <criterion>Displays Total Trips, On-Time Rate among completed trips, and a table of trip records (trip_id, route_name, service_date, performance_status, delay_minutes)</criterion>
    <criterion>Both KPI metrics are calculated strictly from the trips array returned by the endpoint</criterion>
    <criterion>Null delay_minutes values render clearly (e.g., "—") rather than 0</criterion>
    <criterion>Query/network errors returned by the endpoint are surfaced clearly in the UI</criterion>
    <criterion>Existing notebooks under Notebooks/ remain unmodified</criterion>
    <criterion>Checkpoint 2: After running the next Bronze -> Silver -> Gold pipeline update, refreshing the React dashboard shows the new or updated trip and updated KPIs with zero app code changes or redeployment</criterion>
  </acceptance_criteria>
  <complexity>M</complexity>
  <dependencies>Task 1</dependencies>
</task>

---

## Verification Plan

### Checkpoint 1 (After Task 1 Deployment)

1. Run automated unit tests locally: `cd app && npm test`.
2. Deploy `app/` to Databricks Apps with the SQL Warehouse resource attached and Unity Catalog `SELECT` grants applied to the app Service Principal.
3. Request `GET /api/train-performance` from the deployed Databricks App URL.
4. Run the comparison query directly in Databricks SQL:

```sql
SELECT
  trip_id,
  route_name,
  service_date,
  performance_status,
  delay_minutes
FROM rail_analytics.gold.train_service_performance
ORDER BY trip_id;
```

5. Confirm identical row count, column values, and `null` preservation for unfinished trips.
6. Confirm failure visibility (e.g., invalid warehouse or revoked grant surfaces a clear JSON error without exposing credentials).

### Checkpoint 2 (After Task 2 Deployment & Next Pipeline Run)

1. Run automated unit tests and production build locally: `cd app && npm test && npm run build`.
2. Deploy the combined Express + React app from `app/` to Databricks Apps.
3. Open the Databricks App in a browser and confirm Total Trips, On-Time Rate (completed trips only), and the trip table match Gold.
4. Run the next Bronze -> Silver -> Gold pipeline update with at least one new or modified trip in PostgreSQL.
5. Refresh the React dashboard in the browser (without editing or redeploying app code) and verify the new/updated trip and recalculated metrics appear.
6. Confirm `git status` shows no modifications to `Notebooks/` and no committed secrets or build artifacts (`node_modules/`, `dist/`, `.env`).

---

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| App Service Principal lacks Unity Catalog or Warehouse permissions | Medium | High | Document exact `GRANT` statements in prerequisites; surface Databricks `PERMISSION_DENIED` messages clearly without leaking secrets |
| Serverless/Pro SQL Warehouse cold start exceeds initial `wait_timeout` | Medium | Medium | Set `wait_timeout: "30s"` and implement bounded status polling (`GET /api/2.0/sql/statements/{id}`) with a clear timeout error |
| Row growth exceeds single inline response chunk | Low | Medium | Follow `next_chunk_internal_link` / chunk pagination in `databricks-sql.js` rather than assuming a single chunk or fixed row count |
| Browser or proxy caches stale API responses after a Gold refresh | Medium | Medium | Send `Cache-Control: no-store` on `GET /api/train-performance` |
| Division-by-zero or miscounted on-time rate when trips are `canceled` or `in_progress` | Low | Medium | Define completed trips explicitly as `performance_status` in `["on_time", "late"]`; return `null` (`N/A`) when completed count is 0 and unit-test edge cases |

---

## Open Items

- Confirm whether you also want [.aceconfig](../../.aceconfig) and [docs/context/ACTIVE_CONTEXT.md](../context/ACTIVE_CONTEXT.md) updated for Train Analytics during execution, or kept strictly out of scope while focusing on `app/`.
- Confirm whether `GET /api/train-performance` response keys should match Gold snake_case (`trip_id`, `route_name`, `service_date`, `performance_status`, `delay_minutes`) as shown above.

---

## Approval

| Role | Name | Date | Status |
| --- | --- | --- | --- |
| Architect | ACE Architect | 2026-12-03 | Ready for Review |
| Stakeholder | Bryan | | Pending |

---

<!-- markdownlint-disable-next-line MD036 -- file footer metadata, not a section heading -->
_Implementation Plan - ACE-Framework v2.3_
