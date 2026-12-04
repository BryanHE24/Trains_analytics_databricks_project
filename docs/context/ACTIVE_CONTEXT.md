# Active Context: Session Handoff

**Last Updated:** 2026-12-04
**Session Focus:** Rail Analytics App — Prepared `app/` for Vercel Preview deployment (local verification passed; hosted verification pending)

## Completed

- **Milestone 1 (`9998828` — `Implement and verify live Databricks Gold API`):**
  - Implemented Express backend in `app/` with `GET /api/train-performance` reading `rail_analytics.gold.train_service_performance` live via the Databricks SQL Statement Execution REST API (OAuth M2M with `scope: "sql:read:restricted-query"`).
- **Milestone 2 (`fbb2f12` — `Build React dashboard for live Gold data`):**
  - Built single-page React + Vite dashboard in `app/` (`Total trips`, `On-time rate`, trip records table, dark charcoal styling, Vite dev proxy `/api` → `localhost:8000`).
- **Milestone 3 (`Prepare train dashboard for Vercel deployment`):**
  - Extracted the shared request handler into `app/server/train-performance-handler.js` (`applySecurityHeaders`, `createTrainPerformanceHandler`, `writeLog`) so Express and Vercel execute the exact same handler, response contract (`{ "source": "gold", "trips": [...] }`), error handling, and `createDatabricksSqlClient()`.
  - Updated `app/server/index.js` to reuse `app/server/train-performance-handler.js` without changing local Express or Databricks Apps behavior.
  - Added Vercel Node.js serverless function `app/api/train-performance.js` exporting the shared handler (read-only `GET`, `405 Method Not Allowed` for non-`GET`, `Cache-Control: no-store`, security headers).
  - Added `app/vercel.json` configuring Vite build (`buildCommand: "npm run build"`, `outputDirectory: "dist"`), `api/train-performance.js` (`maxDuration: 60`), and SPA fallback rewrite excluding `/api/*`.
  - Added `.vercel` and `app/.vercel` to `.gitignore`.
  - Preserved `app/src/*` dashboard design, `app/server/databricks-sql.js` (including `scope: "sql:read:restricted-query"`), `.aceconfig`, and all notebooks under `Notebooks/` untouched.

## Required Server-Side Environment Variables (Vercel Project Settings)

Configure these four server-side variables in Vercel (**Preview** and/or **Production** scopes — never prefix with `VITE_` and never commit values to Git):

- `DATABRICKS_HOST` = `<your-databricks-workspace-url>`
- `DATABRICKS_CLIENT_ID` = `<your-service-principal-client-id>`
- `DATABRICKS_CLIENT_SECRET` = `<your-service-principal-client-secret>`
- `DATABRICKS_WAREHOUSE_ID` = `<your-sql-warehouse-id>`

## Verification Status

### Local Verification (Completed — 2026-12-04)

- **Automated tests:** `cd app && npm.cmd test` — **15/15 passing** (including restricted OAuth scope assertion and shared Vercel Node.js handler `GET`/`405` checks).
- **Production build:** `cd app && npm.cmd run build` (`vite build`) — **passed** in 512ms (`dist/index.html`, CSS, JS bundle).
- **Bundle secret scan:** Scanned all files under `app/dist/` — **0 references** to `DATABRICKS_HOST`, `DATABRICKS_CLIENT_ID`, `DATABRICKS_CLIENT_SECRET`, or `DATABRICKS_WAREHOUSE_ID`.
- **Live Gold API verification (Express):** Local `GET http://localhost:8000/api/train-performance` returned HTTP `200`, `source: "gold"`, **6 trips**, **50% on-time rate** (`4` completed), trip `105` on `Central Line` (`2026-12-01`) marked `Late` (`12 min`), and `2` `null` delays preserved; `GET http://localhost:8000/` returned HTTP `200` serving `app/dist/index.html`.
- **Live Gold API verification (Vercel function):** Direct invocation of `app/api/train-performance.js` against live Gold returned HTTP `200`, `source: "gold"`, `6` trips, and `Cache-Control: no-store`.

### Hosted Verification — Vercel Preview (Pending User Push & Deploy)

- [ ] Push local `master` commits to GitHub.
- [ ] Create/import Vercel project with **Root Directory** set to `app`, configure the 4 server-side Databricks environment variables for **Preview**, and trigger a Vercel Preview deployment.
- [ ] Verify `GET https://<preview-url>/api/train-performance` returns HTTP `200`, `source: "gold"`, live Gold trips with `YYYY-MM-DD` dates, numeric delays, and preserved `null` delays.
- [ ] Open `https://<preview-url>/` in a browser and verify `Total trips`, `On-time rate`, trip table (`—` for `null` delays), and Refresh button match the live Gold table without exposing credentials in client assets or network responses.

## Current State

- Local backend, React dashboard, and Vercel Preview configuration are implemented, tested, and committed locally on `master`.
- Hosted Vercel Preview verification is recorded as **pending** until the user pushes to GitHub and deploys.

## Next Steps

1. Push `master` commits to GitHub.
2. Create the Vercel Preview deployment (Root Directory: `app`) with the 4 server-side Databricks environment variables.
3. Run hosted verification on the Preview URL (both `/` dashboard and `/api/train-performance`), then record the result in `ACTIVE_CONTEXT.md`.

## Blockers/Issues

- None. `.aceconfig` and `Notebooks/` remain untouched.
