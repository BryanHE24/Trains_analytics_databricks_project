# Train Service Performance Analytics

A data engineering project that turns synthetic rail trip records into an interactive dashboard. Databricks ingests and transforms data from Lakebase PostgreSQL, and a React website hosted on Vercel displays the latest published results.

**[Live dashboard](https://trainanalytics.vercel.app/)** · **[API response](https://trainanalytics.vercel.app/api/train-performance)** · **[Setup and operations guide](docs/TRAIN_SERVICE_PERFORMANCE_GUIDE.md)**

## What the dashboard shows

- Trip status by route and service date
- Total trips and the on-time rate among completed trips
- Arrival delay in minutes, with trips arriving more than five minutes late classified as **Late**

## Architecture

![Architecture showing how scheduled Lakeflow jobs publish trip records to Gold and how the React dashboard retrieves them through the backend API](docs/TRAIN_SERVICE_ARCHITECTURE.png)

Two independent Lakeflow jobs run on Costa Rica time. The **6:00 a.m.** job generates a synthetic trip in Lakebase PostgreSQL. The **6:15 a.m.** job reads the source through Unity Catalog and prepares it in three stages:

| Stage | Responsibility |
| --- | --- |
| Bronze | Incrementally loads new and updated trips into Delta using `updated_at` and `MERGE`. |
| Silver | Validates and cleans trip records with PySpark, calculates arrival delay, and assigns a performance status. |
| Gold | Publishes one row per trip to `rail_analytics.gold.train_service_performance`. |

## How the website reads from Databricks

When a viewer clicks **Refresh**, React calls `GET /api/train-performance`. The server-side handler authenticates to Databricks with a dedicated service principal using OAuth machine-to-machine authentication. It runs a fixed, read-only query through the Databricks SQL Statement Execution API and returns the trip records as JSON.

Access requires permission to use the SQL warehouse and the Unity Catalog grants `USE CATALOG`, `USE SCHEMA`, and `SELECT` for the target table. Databricks credentials stay in the backend environment.

## End-to-end verification

When the generator created **trip 107**, Lakebase contained **seven trips** while Gold still contained **six**. After the separate ETL job ran, the hosted API returned **seven trips**, including trip 107 as **In progress**. The website could retrieve the new record on refresh without a redeploy.

## Repository layout

| Path | Contents |
| --- | --- |
| [`Notebooks/`](Notebooks/) | Synthetic trip generator and Bronze, Silver, and Gold notebooks |
| [`app/src/`](app/src/) | React dashboard and metric calculations |
| [`app/server/`](app/server/) | Express server and Databricks SQL client |
| [`app/api/`](app/api/) | Vercel API entry point |
| [`app/test/`](app/test/) | Backend and dashboard metric tests |
| [`docs/`](docs/) | Architecture diagram and setup guide |

## Run the dashboard locally

Use Node.js 20.6 or newer. Follow the [setup guide](docs/TRAIN_SERVICE_PERFORMANCE_GUIDE.md) to configure the SQL warehouse and grant the application's service principal access to Gold.

Create `app/server/.env.local` with your workspace values:

```dotenv
DATABRICKS_HOST=https://<workspace-host>
DATABRICKS_CLIENT_ID=<service-principal-client-id>
DATABRICKS_CLIENT_SECRET=<service-principal-client-secret>
DATABRICKS_WAREHOUSE_ID=<sql-warehouse-id>
```

From the repository root, install dependencies and start the backend:

```bash
cd app
npm ci
node --env-file=server/.env.local server/index.js
```

In a second terminal, start the frontend:

```bash
cd app
npm run dev
```

Open [localhost:5173](http://localhost:5173). Vite proxies API requests to the local Express server. From `app/`, run `npm test` to check the app and `npm run build` to compile it for production.
