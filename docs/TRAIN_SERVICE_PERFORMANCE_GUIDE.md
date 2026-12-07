# Train Service Performance Analytics

**End-to-end implementation guide and operations runbook**  
**Project record through December 6, 2026 · Costa Rica time**

[GitHub repository](https://github.com/BryanHE24/Trains_analytics_databricks_project) · [Live React dashboard](https://trainanalytics.vercel.app/) · [Live Gold API](https://trainanalytics.vercel.app/api/train-performance)

## Contents

- [1. Project description and scope](#1-project-description-and-scope)
- [2. Set up and seed Lakebase PostgreSQL](#2-set-up-and-seed-lakebase-postgresql)
- [3. Bronze ingestion](#3-bronze-ingestion)
- [4. Silver transformation in PySpark](#4-silver-transformation-in-pyspark)
- [5. Gold table and metric definitions](#5-gold-table-and-metric-definitions)
- [6. Connect the external backend to Databricks](#6-connect-the-external-backend-to-databricks)
- [7. React dashboard and deployment](#7-react-dashboard-and-deployment)
- [8. Automate the data flow with two separate Lakeflow jobs](#8-automate-the-data-flow-with-two-separate-lakeflow-jobs)
- [9. End-to-end validation and operational checks](#9-end-to-end-validation-and-operational-checks)
- [10. Power BI setup and verification](#10-power-bi-setup-and-verification)
- [11. Git, ACE, and handoff](#11-git-ace-and-handoff)
- [12. Certification practice and demonstration](#12-certification-practice-and-demonstration)

## 1. Project description and scope

Train Service Performance Analytics is a data engineering project for monitoring synthetic commuter rail operations. It answers **which routes experience delays and cancellations, and when those events occur**. Lakebase PostgreSQL holds operational records, Databricks builds governed Delta tables through Bronze, Silver, and Gold, and an Express-backed React application on Vercel presents the results. Power BI is a second planned consumer of the same Gold table for route and date analysis. The React dashboard is a core project deliverable and demonstrates how an application hosted outside Databricks can authenticate, run a governed query, and display current data.

The project covers PostgreSQL source modeling, initial and incremental ingestion, PySpark cleaning, a BI-ready Delta table, OAuth service-to-service authentication, the local and hosted dashboard, and two independent scheduled jobs. The design uses batch processing. Dashboard refresh queries the latest published Gold rows. Data entered in PostgreSQL becomes visible after ETL completes and the viewer clicks **Refresh** or reloads the page.

| Deliverable | Observed status |
| --- | --- |
| Lakebase schema and source records | Verified with direct reads and an automated insert |
| Bronze, Silver, and Gold notebooks | Original notebooks reviewed in GitHub. User reported the updated ETL run succeeded in Databricks |
| Local Express API and React dashboard | ACE reported live local checks, 15 passing tests after Vercel preparation, and a passing production build |
| Hosted app and Gold API | Dashboard deployment demonstrated. The hosted API was previously checked with seven records, including generated trip 107 |
| Independent generator and ETL schedules | User reported configuring both after the successful manual run. First unattended scheduled results have yet to be captured in the project record |
| Live replay of the same generator batch ID | Retry behavior covered by local tests. A repeat against Lakebase has yet to be captured |
| Power BI | Gold schema and KPI definitions are ready. Report creation and publication have yet to be confirmed |

### Architecture

```mermaid
flowchart TD
  G["Lakeflow generator job"] --> P["Lakebase PostgreSQL"]
  P --> U["Unity Catalog rail_source"]
  U --> B["Bronze Delta"]
  subgraph E["Independent Lakeflow ETL job"]
    B --> S["Silver Delta"]
    S --> D["Gold Delta"]
  end
  D --> W["Databricks SQL warehouse"]
  W --> A["Express handler on Vercel"]
  A --> R["React dashboard"]
  W -.-> BI["Power BI report"]
```

The PostgreSQL database is the handoff between the two jobs. The generator commits one source trip. On its own schedule, ETL reads records that are newer than its Bronze watermark. The React app reads the published Gold table through the SQL warehouse. The warehouse is the compute endpoint. Unity Catalog manages the tables and their permissions.

### Prerequisites and object inventory

| Component | Setting |
| --- | --- |
| Databricks workspace | Access to Lakebase Autoscaling, Unity Catalog, Lakeflow Jobs, and serverless compute |
| Lakebase project and branch | `train-analytics-db`, project branch resource `projects/train-analytics-db/branches/production` |
| PostgreSQL database and schema | `databricks_postgres` and `rail_ops` |
| PostgreSQL source tables | `rail_ops.routes`, `rail_ops.train_trips` |
| Lakebase catalog in Unity Catalog | `rail_source`, with `rail_source.rail_ops.routes` and `rail_source.rail_ops.train_trips` |
| Delta catalog and schemas | `rail_analytics.bronze`, `rail_analytics.silver`, `rail_analytics.gold` |
| Gold table | `rail_analytics.gold.train_service_performance` |
| Dashboard identity | Databricks service principal `External-Apps-SP` |
| Dashboard compute | Databricks SQL warehouse with **Can use** granted to the service principal |
| Local tooling | VS Code, Git Bash, Node.js with built-in `fetch` and `--env-file`, npm, ACE scaffold |
| Hosted application | Vercel project built from `app/` |
| BI authoring | Power BI Desktop, workspace access, and a Gold reader identity |

## 2. Set up and seed Lakebase PostgreSQL

1. In Lakebase, open or create the Autoscaling project `train-analytics-db`. Select the production branch and database `databricks_postgres`. Run PostgreSQL DDL in the **Lakebase SQL Editor** on that branch.
2. Create `rail_ops` and the two operational tables. The SQL below reproduces the initial seed schema. The generator also supports a `trip_id` with a database default or identity if the live table differs. Keep the same field names and semantics.
3. Leave OAuth enabled for the branch. When the roles page reports an OAuth-only project, use a Lakebase token and an authorized PostgreSQL role. The production workflow used an SDK-generated database credential for the generator and a registered Unity Catalog catalog for Bronze.
4. Use the source SQL editor to verify both tables before proceeding to Databricks notebooks.

```sql
CREATE SCHEMA IF NOT EXISTS rail_ops;

CREATE TABLE IF NOT EXISTS rail_ops.routes (
    route_id integer PRIMARY KEY,
    route_name text NOT NULL
);

CREATE TABLE IF NOT EXISTS rail_ops.train_trips (
    trip_id integer PRIMARY KEY,
    route_id integer NOT NULL REFERENCES rail_ops.routes(route_id),
    scheduled_arrival timestamptz NOT NULL,
    actual_arrival timestamptz,
    service_status text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO rail_ops.routes (route_id, route_name)
VALUES (1, 'Central Line'), (2, 'Pacific Line')
ON CONFLICT (route_id) DO NOTHING;

INSERT INTO rail_ops.train_trips
    (trip_id, route_id, scheduled_arrival, actual_arrival, service_status)
VALUES
    (101, 1, '2026-12-01 07:00:00-06', '2026-12-01 07:02:00-06', 'completed'),
    (102, 1, '2026-12-01 08:00:00-06', '2026-12-01 08:09:00-06', 'completed'),
    (103, 2, '2026-12-01 07:30:00-06', NULL, 'canceled'),
    (104, 2, '2026-12-01 08:30:00-06', '2026-12-01 08:35:00-06', 'completed'),
    (105, 1, '2026-12-01 09:00:00-06', NULL, 'in_progress')
ON CONFLICT (trip_id) DO NOTHING;

SELECT trip_id, route_id, service_status, updated_at
FROM rail_ops.train_trips
ORDER BY trip_id;
```

`updated_at` is the change marker for Bronze. The seed DDL assigns it on insert. Applications updating an existing row must also advance it, unless the live table already has a trigger that does so. The initial demo updated trip 105 and inserted trip 106.

```sql
UPDATE rail_ops.train_trips
SET service_status = 'completed',
    actual_arrival = scheduled_arrival + INTERVAL '12 minutes',
    updated_at = CURRENT_TIMESTAMP
WHERE trip_id = 105
  AND service_status = 'in_progress';

INSERT INTO rail_ops.train_trips
    (trip_id, route_id, scheduled_arrival, service_status)
VALUES (106, 2, '2026-12-02 09:30:00-06', 'in_progress')
ON CONFLICT (trip_id) DO NOTHING;
```

Apply the change script after the initial Bronze load to reproduce the incremental demo. For a reproduction of the original five-trip baseline, start with a fresh development database or isolated schemas.

## 3. Bronze ingestion

### 3.1 Original JDBC implementation

The project first proved database ingestion with a Unity Catalog connection of type **JDBC**. The working notebook refers to it as `rail_prod_jdbc`. An earlier connection listing showed `rail_postgres_prod`. When comparing the objects, check the connection name configured in the actual notebook and the one listed in the workspace.

1. In an Analytics workspace, open **Catalog Explorer → Connections**. Locate or create the JDBC connection. If you are creating it, supply the PostgreSQL JDBC driver through the supported Maven or Unity Catalog volume option. Use class `org.postgresql.Driver` and a JDBC URL in the form `jdbc:postgresql://<lakebase-endpoint-dns>:5432/databricks_postgres?sslmode=require`.
2. Provide the authorized Lakebase PostgreSQL role and the Lakebase database credential in the connection’s credential fields. The Postgres Connect panel can display a `postgresql://` URI. Use its endpoint and database to form the JDBC URL. Keep the password or token in the credential field.
3. Verify that the connection allows the options required by the notebook. The recorded allowlist included `dbtable,query,partitionColumn,lowerBound,upperBound,numPartitions`. The notebook uses `query` and the `databricks.connection` option to reference the saved connection.
4. Attach compute to `01_ingest_bronze.ipynb`. Use Python cells for Spark code and SQL cells for SQL. Start with a small read. Initial output contained trip IDs 101–105.

```python
def read_postgres(query):
    return (
        spark.read.format("jdbc")
        .option("databricks.connection", "rail_prod_jdbc")
        .option("query", query)
        .load()
    )

display(read_postgres("SELECT trip_id, service_status FROM rail_ops.train_trips"))
```

The original incremental cell aligned Spark to UTC, read `MAX(updated_at)` from Bronze, and inserted that watermark into a PostgreSQL `TIMESTAMPTZ` filter. A Lakebase database token supplied manually to the JDBC connection worked during development. The scheduled job later failed at the PostgreSQL login with `OAuth: User is not authorized`. A manually saved short-lived credential made that setup unsuitable for this unattended workflow. The working cutover below replaces that authentication path for Bronze. [Databricks JDBC setup](https://docs.databricks.com/aws/en/connect/jdbc-connection) · [Lakebase credential generation](https://docs.databricks.com/aws/en/oltp/projects/external-apps-connect)

### 3.2 Current implementation through `rail_source`

1. Switch to the **Analytics and AI** workspace view and open **Catalog Explorer**.
2. Choose **Create catalog**, name it `rail_source`, and select **Lakebase Postgres → Autoscaling**.
3. Pick project `train-analytics-db`, branch `production`, and database `databricks_postgres`. The registration exposes existing PostgreSQL schemas and tables under a catalog. If `rail_ops` is missing, confirm the selected branch and database, then confirm the schema exists in the Lakebase SQL Editor.
4. Select a serverless SQL warehouse in the SQL Editor. Query the registered table below. The six-row checkpoint had latest update `2026-12-02T20:23:41.522+00:00`.
5. Use serverless compute for the notebook and ETL job. The job's **Run as** identity needs `USE CATALOG` on `rail_source`, `USE SCHEMA` on `rail_source.rail_ops`, and `SELECT` on its two source tables. It also needs the required Unity Catalog permissions to read and write the target tables and create them if absent. Use the existing owner or grant narrowly for the job’s identity.

```sql
SELECT COUNT(*) AS trip_count, MAX(updated_at) AS latest_update
FROM rail_source.rail_ops.train_trips;
```

[Register a Lakebase database in Unity Catalog](https://docs.databricks.com/aws/en/oltp/projects/register-uc)

### 3.3 Load and merge logic

In `Notebooks/01_ingest_bronze.ipynb`, create `rail_analytics` and `rail_analytics.bronze` if needed. Read the registered source tables. Write them to Delta with `mode("ignore")` for the initial load, so later runs keep the existing target tables. Read the stored watermark, compare it against the source timestamp directly in Spark, and create the temp view. The following is a reproduction of the essential logic.

```python
from pyspark.sql import functions as F

routes = spark.table("rail_source.rail_ops.routes")
source_trips = spark.table("rail_source.rail_ops.train_trips")

routes.write.format("delta").mode("ignore").saveAsTable("rail_analytics.bronze.routes")
source_trips.write.format("delta").mode("ignore").saveAsTable(
    "rail_analytics.bronze.train_trips"
)

last_loaded_at = spark.sql("""
    SELECT MAX(updated_at) AS last_loaded_at
    FROM rail_analytics.bronze.train_trips
""").first()["last_loaded_at"]

changed_trips = source_trips
if last_loaded_at is not None:
    changed_trips = source_trips.filter(F.col("updated_at") > F.lit(last_loaded_at))

changed_trips.createOrReplaceTempView("changed_train_trips")
```

Run the merge in the same notebook session after the temp view exists.

```sql
MERGE INTO rail_analytics.bronze.train_trips AS target
USING changed_train_trips AS source
ON target.trip_id = source.trip_id
WHEN MATCHED AND source.updated_at > target.updated_at THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;
```

The watermark selects newer records. The merge matches by trip ID so existing trips can change status without adding a second row. The two timestamps in the match condition protect a newer Bronze row from an older source version. The initial write can already contain every current row, in which case the same run's incremental step can correctly find zero changes.

**Design limits.** The strict global watermark assumes each new change has an `updated_at` later than the previous maximum. An equal-timestamp arrival or a backdated update can be skipped. This demonstration handles inserts and updates, and leaves PostgreSQL deletions outside its scope. The routes table is initialized once and the synthetic generator picks existing routes. Adding or renaming routes would require a separate Bronze refresh strategy. Silver and Gold rebuild from their upstream tables each run.

### 3.4 Cut over the notebook used by the job

ACE changed the local Bronze notebook in commit `522aab9`. The existing Databricks workspace task still pointed to the JDBC version, which explained why it could fail with the same OAuth error after local code was fixed. Import the updated notebook into the Databricks workspace, for example under `Rail Job Notebooks`, or sync the Git checkout containing the commit. Edit the ETL job's Bronze task, select that exact notebook, save, and run the job. Open the task’s run details to confirm the notebook used `spark.table("rail_source.rail_ops.train_trips")`. The user reported the rerun succeeded.

## 4. Silver transformation in PySpark

`Notebooks/02_transform_silver.ipynb` reads both Bronze tables and builds `rail_analytics.silver.train_trips`.

1. Normalize `service_status` with `lower(trim(...))`.
2. Inner-join on `route_id` to add `route_name`. Unmatched routes fall out of the result.
3. Keep rows with a scheduled arrival. Completed trips require an actual arrival. Canceled or in-progress trips require an absent actual arrival. Other statuses fall out of the result.
4. Subtract scheduled arrival from actual arrival in microseconds, then divide by 60,000,000 to convert to minutes. Clamp early completed arrivals to zero. Leave unfinished-trip delays null.
5. Label a completed trip `late` when its delay exceeds five minutes. A delay of exactly five minutes is `on_time`. Keep `canceled` and `in_progress` for the remaining valid rows.
6. Create the Silver schema and overwrite the Silver Delta table from the current result. Run all Python cells in order. Variables such as `valid_trips` and `silver` are created in earlier cells and need to exist in the current notebook session.

```python
from pyspark.sql import functions as F

trips = spark.table("rail_analytics.bronze.train_trips")
routes = spark.table("rail_analytics.bronze.routes")

trips_with_routes = trips.withColumn(
    "service_status", F.lower(F.trim(F.col("service_status")))
).join(routes, on="route_id", how="inner")

completed = F.col("service_status") == "completed"
has_arrival = F.col("actual_arrival").isNotNull()
unfinished = F.col("service_status").isin("canceled", "in_progress")

valid_trips = trips_with_routes.filter(
    F.col("scheduled_arrival").isNotNull()
    & ((completed & has_arrival) | (unfinished & ~has_arrival))
)

arrival_difference = (
    F.unix_micros("actual_arrival") - F.unix_micros("scheduled_arrival")
) / 60_000_000

silver = valid_trips.withColumn(
    "delay_minutes", F.when(completed, F.greatest(F.lit(0), arrival_difference))
).withColumn(
    "performance_status",
    F.when(F.col("delay_minutes") > 5, "late")
     .when(completed, "on_time")
     .otherwise(F.col("service_status"))
)

spark.sql("CREATE SCHEMA IF NOT EXISTS rail_analytics.silver")
silver.write.format("delta").mode("overwrite").saveAsTable("rail_analytics.silver.train_trips")
```

## 5. Gold table and metric definitions

`Notebooks/03_build_gold.ipynb` publishes one row per trip. The session timezone ensures that the date cast uses the local scheduled service day. The table preserves the trip-level grain so React and Power BI can calculate their own aggregations.

```sql
SET TIME ZONE 'America/Costa_Rica';
CREATE SCHEMA IF NOT EXISTS rail_analytics.gold;

CREATE OR REPLACE TABLE rail_analytics.gold.train_service_performance
USING DELTA AS
SELECT
    trip_id,
    route_name,
    CAST(scheduled_arrival AS DATE) AS service_date,
    performance_status,
    delay_minutes
FROM rail_analytics.silver.train_trips;
```

| Field | Meaning |
| --- | --- |
| `trip_id` | Unique trip identifier inherited from the source |
| `route_name` | Display name resolved from `routes` |
| `service_date` | Scheduled arrival date in Costa Rica |
| `performance_status` | `on_time`, `late`, `canceled`, or `in_progress` |
| `delay_minutes` | Nonnegative minutes for completed trips, null for canceled or in-progress trips |

| Metric | Definition |
| --- | --- |
| Total trips | Count all rows at the current report grain or filter |
| Completed trips | Count `on_time` and `late` |
| On-time rate | `on_time / (on_time + late)`. Display a dash or blank when there are zero completed trips |
| Average delay | Average `delay_minutes` among completed trips, including zeros for early or exactly on-schedule arrivals |
| Cancellations | Count `canceled` separately |
| Late trips | Count `late` |

```sql
SELECT
    route_name,
    service_date,
    COUNT(*) AS trips,
    COUNT_IF(performance_status = 'late') AS late_trips,
    COUNT_IF(performance_status = 'canceled') AS cancellations,
    AVG(delay_minutes) AS avg_completed_delay_minutes,
    TRY_DIVIDE(
        COUNT_IF(performance_status = 'on_time'),
        COUNT_IF(performance_status IN ('on_time', 'late'))
    ) AS on_time_rate
FROM rail_analytics.gold.train_service_performance
GROUP BY route_name, service_date
ORDER BY service_date, route_name;
```

## 6. Connect the external backend to Databricks

### 6.1 What the connection does

React sends a same-origin `GET /api/train-performance`. The Node.js handler in Express locally, or in a Vercel function when hosted, obtains a Databricks workspace OAuth access token and sends a fixed SQL statement to a Databricks SQL warehouse over HTTPS. The warehouse enforces the service principal’s Unity Catalog privileges and reads the Gold table. The backend converts the result to JSON and sends it to the browser. The browser calculates the two dashboard metrics from that response.

```mermaid
sequenceDiagram
  participant R as React browser
  participant A as Express or Vercel handler
  participant O as Databricks OAuth
  participant W as Databricks SQL API
  R->>A: GET /api/train-performance
  opt Cached token missing or expiring
    A->>O: Client credentials + restricted SQL scope
    O-->>A: Short-lived access token
  end
  A->>W: Submit fixed Gold SELECT with bearer token
  W-->>A: Statement status and result data
  opt Statement pending or more chunks available
    A->>W: Poll status or fetch additional chunks
    W-->>A: Final status or result rows
  end
  A-->>R: Gold JSON with no-store
```

There are three separate layers of backend authorization. Scope controls which API operations a token can request. Warehouse access controls whether the principal can use the compute. Unity Catalog controls whether it can read the Gold object. The PostgreSQL credential used by the generator belongs to a different connection and identity path.

### 6.2 Create the service principal and scoped secret

1. Open Databricks **Settings → Identity and access → Service principals** as an authorized workspace admin. Add or assign a service principal named `External-Apps-SP` to the workspace. Open the principal's details and record its **Application ID**. This is `DATABRICKS_CLIENT_ID`.
2. In the principal's **Secrets** tab, choose **Generate secret**. Add the **SQL** scope with **Read + Restricted query**. Record the expiration date and store the generated secret immediately in the appropriate server-side environment. This is `DATABRICKS_CLIENT_SECRET`.
3. Configure the code to request `sql:read:restricted-query`. In the project, the scope is in `app/server/databricks-sql.js`. The four environment variables below are sufficient with that implementation.
4. Copy the base URL of your Analytics workspace from the browser address bar. Use a value like `https://<workspace>.cloud.databricks.com` for `DATABRICKS_HOST`. The workspace domain hosts both `/oidc/v1/token` and the SQL APIs.
5. Open **SQL Warehouses**, select the warehouse, and get its ID from the warehouse details, the warehouse URL, or the final segment of its SQL warehouse HTTP path. Set this ID as `DATABRICKS_WAREHOUSE_ID`. In the warehouse permissions, grant `External-Apps-SP` **Can use**.

The principal's own **Permissions** tab governs who can manage or use that identity. Its **Secrets** tab creates OAuth credentials. Warehouse permission is set on the warehouse. Table access is set in Unity Catalog. [Databricks M2M OAuth setup](https://docs.databricks.com/aws/en/dev-tools/auth/oauth-m2m) · [SQL scope modifiers](https://docs.databricks.com/aws/en/dev-tools/auth/scope-modifiers)

### 6.3 Grant Unity Catalog access

In the Databricks SQL Editor, run the three statements as an identity able to grant the privileges. Substitute the service principal **Application ID** for the placeholder. The backticks quote that ID as a principal in Databricks SQL.

```sql
GRANT USE CATALOG ON CATALOG rail_analytics TO `<app-client-id>`;
GRANT USE SCHEMA ON SCHEMA rail_analytics.gold TO `<app-client-id>`;
GRANT SELECT ON TABLE rail_analytics.gold.train_service_performance
TO `<app-client-id>`;
```

These grants let the principal traverse the catalog and schema and read the specific table. The project verified this distinction when OAuth succeeded but the statement response returned `INSUFFICIENT_PERMISSIONS` for `USE CATALOG`. The live query worked after the Unity Catalog grants were applied.

### 6.4 Supply local environment variables

From the repository's `app/` directory in Git Bash, keep the local configuration at `server/.env.local`. Its contents use the following names and placeholders.

```dotenv
DATABRICKS_HOST=https://<workspace>.cloud.databricks.com
DATABRICKS_CLIENT_ID=<service-principal-application-id>
DATABRICKS_CLIENT_SECRET=<oauth-client-secret>
DATABRICKS_WAREHOUSE_ID=<sql-warehouse-id>
```

| Setting | Used for |
| --- | --- |
| `DATABRICKS_HOST` | Workspace URL for the token and SQL requests |
| `DATABRICKS_CLIENT_ID` | OAuth service principal username in HTTP Basic authentication |
| `DATABRICKS_CLIENT_SECRET` | OAuth client credential used only in the backend |
| `DATABRICKS_WAREHOUSE_ID` | ID sent in the SQL execution request body |

```bash
# From the repository root
cd app
npm ci
git check-ignore server/.env.local
node --env-file=server/.env.local server/index.js
```

The server starts on port 8000 by default. A successful start proves Node located the environment file and bound the port. Run the API request in another Git Bash window to verify authentication, warehouse access, and table access.

```bash
curl -i http://localhost:8000/api/train-performance
```

The actual setup initially failed because the terminal was already in `app/` and the command still prefixed paths with `app/`. Another attempt looked for `.env.local` directly under `app/` while it was under `app/server/`. From the repository root the equivalent Node command is `node --env-file=app/server/.env.local app/server/index.js`. Server credentials belong in a Git-ignored local file or the Vercel environment. Use server-side variable names without the `VITE_` prefix.

### 6.5 OAuth request and token lifecycle

The backend performs the following HTTPS request. This is a protocol example using placeholders.

```http
POST /oidc/v1/token HTTP/1.1
Host: <workspace>.cloud.databricks.com
Authorization: Basic <base64 of client_id:client_secret>
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&scope=sql%3Aread%3Arestricted-query
```

The token response provides an `access_token` and an expiry duration. The backend caches the token in memory and refreshes near expiry. It retries once with a fresh token after an authenticated SQL request returns `401`. Vercel instances may reuse a token across warm requests and may obtain their own token on a cold start. Token reuse is separate from result freshness. Each API request runs its Gold query. [Databricks workspace token endpoints](https://docs.databricks.com/aws/en/dev-tools/auth/oauth-m2m)

### 6.6 Databricks SQL statement request and result handling

Use the workspace Statement Execution API and include the warehouse ID with the statement. This reproduces the query contract. The backend also implements bounded waiting and result retrieval.

```http
POST /api/2.0/sql/statements HTTP/1.1
Host: <workspace>.cloud.databricks.com
Authorization: Bearer <oauth-access-token>
Content-Type: application/json
```

```json
{
  "warehouse_id": "<sql-warehouse-id>",
  "statement": "SELECT trip_id, route_name, service_date, performance_status, delay_minutes FROM rail_analytics.gold.train_service_performance ORDER BY trip_id",
  "format": "JSON_ARRAY",
  "disposition": "INLINE"
}
```

1. Inspect the statement state in the response. The SQL API can return a successful HTTP status while the statement itself is `PENDING`, `RUNNING`, or `FAILED`. Wait for `SUCCEEDED` before treating the result as data. A warehouse can be starting when the request arrives.
2. For pending or running statements, fetch status from `GET /api/2.0/sql/statements/<statement-id>` with the same authorization. The implementation caps the time spent waiting and attempts cancellation when the budget is exhausted.
3. Read result rows and follow `next_chunk_internal_link` or the chunk-index path if additional inline chunks exist. Inline chunk handling allows the endpoint to read beyond the first chunk, subject to the upstream result-size, execution-time, and function limits. This demo sends the result in a single application response.
4. Map fields to the API contract. Keep `trip_id` numeric, `service_date` as `YYYY-MM-DD`, and `delay_minutes` numeric or null. Preserve the difference between zero delay and a missing arrival.
5. Return `200` with `{ "source": "gold", "trips": [...] }` and `Cache-Control: no-store`. A successful query returning zero rows produces an empty `trips` array. Unavailable or unauthorized reads produce an error response. The handler rejects other HTTP methods with `405` and `Allow: GET`.

The fixed SELECT defines the only public data query. The endpoint accepts no caller-provided SQL. Keep credentials, bearer tokens, and authorization headers out of application responses and logs. Treat the workspace error details shown during local diagnosis as debugging information, especially when publishing screenshots. [Databricks SQL Statement Execution API tutorial](https://docs.databricks.com/aws/en/dev-tools/sql-execution-tutorial)

### 6.7 API contract and code ownership

```json
{
  "source": "gold",
  "trips": [
    {
      "trip_id": 105,
      "route_name": "Central Line",
      "service_date": "2026-12-01",
      "performance_status": "late",
      "delay_minutes": 12
    },
    {
      "trip_id": 107,
      "route_name": "Pacific Line",
      "service_date": "2026-12-04",
      "performance_status": "in_progress",
      "delay_minutes": null
    }
  ]
}
```

This is an excerpt of observed records. The deployed handler obtains them from Gold on request.

| File | Responsibility |
| --- | --- |
| `app/server/databricks-sql.js` | Validate configuration, mint and cache tokens, execute and poll SQL, retrieve chunks, normalize result fields |
| `app/server/train-performance-handler.js` | Shared HTTP handler, response headers, method checking, logging, and error response shaping |
| `app/server/index.js` | Express app for local or standalone use. Serves the API and the compiled React assets in `dist/` |
| `app/api/train-performance.js` | Thin Vercel Node.js function adapter exporting the same handler |
| `app/src/App.jsx`, `metrics.js`, `styles.css` | Dashboard rendering, KPI calculations, and visual styling |
| `app/vite.config.js` | Local development proxy from `/api` to Express on port 8000 |
| `app/test/train-performance.test.js` | SQL client and HTTP handler tests, including restricted scope and method checks |
| `app/test/metrics.test.js` | KPI and display formatting tests |

## 7. React dashboard and deployment

### 7.1 Local dashboard

The design uses original train-related content, dark charcoal surfaces, compact typography, thin borders, and orange accents. The page shows **Total trips**, **On-time rate**, and a table with trip ID, route, service date, delay, and status. It includes loading, empty, error, and retry behavior. A missing delay is displayed as **—**. The first baseline had six rows, of which four were completed and two arrived on time. Trip 105 showed **Late** with a 12-minute delay. Trip 104 was **On time** with a five-minute delay.

With Express already running from section 6, open a second Git Bash window and run:

```bash
cd app
npm run dev
```

Open `http://localhost:5173`. Vite serves React and forwards `/api/train-performance` to `localhost:8000`. The app uses the relative API path in development and on Vercel. To validate the production bundle, run:

```bash
npm test
npm run build
```

The build writes `app/dist/`. Express can serve that bundle at `http://localhost:8000/` alongside the same API. The project passed 15 tests after the Vercel handler was added and ACE reported that its compiled browser bundle scan found no Databricks credential variable references.

### 7.2 Vercel project configuration

1. Create a Vercel project and import the GitHub repository or link your local project through the Vercel CLI. The deployed site is `trainanalytics.vercel.app`. The project record confirms the hosted site, and the exact deployment import path has not been independently established.
2. Set the **Root Directory** to `app`, framework preset to **Vite**, build command to `npm run build`, and output directory to `dist`. With that root, the config is `app/vercel.json` in the repository and the API entry point is `app/api/train-performance.js`.
3. Add all four Databricks variables from section 6 in Vercel **Settings → Environment Variables**, scoped to each environment you deploy to. Use Preview for a validation deployment and Production for the public deployment. Keep the secret a server-side value. Redeploy after changing environment variables because changes apply to new deployments.
4. Build and deploy. The REST path is handled by the Node.js function, while the Vite output serves the React interface. The committed `app/vercel.json` configures a 60-second maximum duration for `api/train-performance.js` and a single-page fallback that excludes the `/api/` paths. The actual duration is subject to the Vercel project and platform limits.
5. Verify the deployed API in a browser or via `curl -i https://trainanalytics.vercel.app/api/train-performance`. Check for JSON, `source: "gold"`, the correct record count and types, and `Cache-Control: no-store`. Open the root URL and click **Refresh**. Compare the displayed metrics and at least one trip against Gold.

An earlier preparation milestone created `app/app.yaml` for a Databricks Apps hosting option. Its resource binding used `DATABRICKS_WAREHOUSE_ID` from a SQL warehouse resource key `sql-warehouse`, and its start command was `npm run start`. Vercel uses its own runtime and environment settings. The dedicated `External-Apps-SP` and Vercel environment variables provide the deployed app's Databricks identity.

The web endpoint is public for this synthetic commuter rail demo. A viewer can request the same scoped Gold response the interface uses. The viewer receives train records. The application retains its privileged connection material on the server. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Vercel environments](https://vercel.com/docs/environment-variables) · [Function duration](https://vercel.com/docs/functions/configuring-functions/duration)

## 8. Automate the data flow with two separate Lakeflow jobs

### 8.1 Job A · Generate a trip in Lakebase

The generator lives in `Notebooks/00_generate_trips.ipynb`. It writes one synthetic trip per successful unique job batch to PostgreSQL. The generator reads existing routes, chooses a route and service outcome deterministically for the supplied batch ID, and inserts a row consistent with Silver validation. PostgreSQL assigns `updated_at`. An actual arrival is present for completed trips and null for canceled or in-progress trips.

**Set up the job identity and the retry ledger.**

1. Choose the job's **Run as** identity in Lakeflow Jobs. Use a workspace user or dedicated service principal that can access the Lakebase project and generate a database credential, with a corresponding Lakebase PostgreSQL role. The job uses the SDK’s available Databricks authentication and mints a database credential for the configured endpoint. The dashboard principal is dedicated to Gold reads.
2. In the Lakebase SQL Editor on the production branch, verify that the PostgreSQL role already exists. If provisioning a new role, use Lakebase's Databricks role management or SQL helper. For a service principal the role name is its application ID. For a user use the user's Databricks identity with type `USER`. Skip role creation if the role already exists.
3. Create the retry ledger and grant the PostgreSQL privileges required by the generator to the configured role. The generator account needs a working default on `updated_at` or an insert trigger that sets it. If `trip_id` is generated by a PostgreSQL sequence, grant access to that sequence as required.
4. Confirm that every additional required field in the live `train_trips` table either has a default or is supported by the generator. The notebook adapts to an optional `scheduled_departure` and checks the table metadata. If it reports an unsupported required field, inspect PostgreSQL's `information_schema.columns`.

Example PostgreSQL setup for a dedicated service principal. Run once as an authorized database administrator and substitute the actual ID.

```sql
-- Provision once if the role and extension are not already available.
CREATE EXTENSION IF NOT EXISTS databricks_auth;
SELECT databricks_create_role('<job-principal-id>', 'SERVICE_PRINCIPAL');

CREATE TABLE IF NOT EXISTS rail_ops.trip_generation_batches (
    batch_id text PRIMARY KEY,
    trip_id bigint,
    created_at timestamptz NOT NULL DEFAULT NOW()
);

GRANT CONNECT ON DATABASE databricks_postgres TO "<job-principal-id>";
GRANT USAGE ON SCHEMA rail_ops TO "<job-principal-id>";
GRANT SELECT ON TABLE rail_ops.routes TO "<job-principal-id>";
GRANT SELECT, INSERT ON TABLE rail_ops.train_trips TO "<job-principal-id>";
GRANT SELECT, INSERT, UPDATE ON TABLE rail_ops.trip_generation_batches
TO "<job-principal-id>";

-- If the trip ID uses a sequence, grant access on the actual named sequence.
-- GRANT USAGE ON SEQUENCE rail_ops.<sequence_name> TO "<job-principal-id>";
```

One transaction reserves the batch ID in the ledger with `INSERT ... ON CONFLICT (batch_id) DO NOTHING RETURNING batch_id`, inserts the trip, and associates the inserted ID with the batch. Duplicate deliveries of a committed batch return `already_exists` and the original trip ID. A failure before commit rolls back both the event and the ledger reservation. Manual trip ID assignment uses a PostgreSQL advisory transaction lock to coordinate among generator runs. This approach keeps the trip table schema compatible with Bronze's `UPDATE SET *` and `INSERT *`. SQL values are supplied as parameters, and the SDK-generated credential is used with `sslmode="require"`. [Lakebase SDK authentication and roles](https://docs.databricks.com/aws/en/oltp/projects/external-apps-connect)

**Create the Lakeflow job.**

1. In **Jobs & Pipelines**, create or open `train-trip-generator`.
2. Add one notebook task `generate_trips` targeting the workspace copy of `00_generate_trips.ipynb`. Select compute that can reach the Lakebase endpoint and has the notebook’s Python dependencies available.
3. Add the task parameters below and set the job’s **Run as** identity. The actual production project and branch names are shown. Use the endpoint's real resource ID as copied from Lakebase.

| Task parameter | Value | What it does |
| --- | --- | --- |
| `batch_id` | `{{job.run_id}}` | Stable value for the job run. It deduplicates retry attempts that reuse that value |
| `lakebase_endpoint` | `projects/train-analytics-db/branches/production/endpoints/<endpoint-id>` | Full endpoint resource used by the SDK to resolve the host and mint the credential |
| `pg_database` | `databricks_postgres` | Database where the `rail_ops` tables live |
| `pg_host` | Empty for SDK resolution, or the endpoint DNS | Optional override of the PostgreSQL host |
| `pg_port` | `5432` | PostgreSQL TCP port |

The branch resource `projects/train-analytics-db/branches/production` identifies the branch. Append `/endpoints/<endpoint-id>` to identify the endpoint that the notebook requires. Pass the Lakebase host only to the generator when needed. The Express host is the Databricks workspace URL.

4. Run the generator manually once, then open the notebook task output. The observed result had `status: "inserted"`, batch `496022151290033`, and trip `107` on Pacific Line. It was scheduled for `2026-12-04 23:08:00+00:00`, marked `in_progress`, and had a null actual arrival. PostgreSQL assigned `2026-12-04 23:13:52.379875+00:00` to `updated_at`.
5. To validate live retry safety, pass that same test batch ID to a controlled rerun, check for `already_exists`, and verify the trip appears once. A normal new **Run now** gets a new job run ID and is expected to generate another trip. [Lakeflow dynamic value references](https://docs.databricks.com/aws/en/jobs/dynamic-value-references)

### 8.2 Job B · Refresh Bronze, Silver, and Gold

Open the existing ETL job in **Jobs & Pipelines**. `train-service-refresh` is the descriptive name used in the guide. The existing job was initially found under a different label. Create or edit three tasks on serverless compute and connect them in the order below.

| Order | Task key | Notebook | Task that must succeed first |
| --- | --- | --- | --- |
| 1 | `ingest_bronze` | Updated `Notebooks/01_ingest_bronze.ipynb` using `rail_source` | None |
| 2 | `transform_silver` | `Notebooks/02_transform_silver.ipynb` | `ingest_bronze` |
| 3 | `build_gold` | `Notebooks/03_build_gold.ipynb` | `transform_silver` |

Check that the ETL job's **Run as** identity can read the registered Lakebase source and build the Delta tables. Choose the exact workspace path for each notebook. Open the Bronze task and verify that it points to the imported or synced version containing `rail_source`. The project initially had the older JDBC notebook selected. The successful rerun followed the task path update.

### 8.3 Schedules

In each job, open **Schedules & Triggers** and choose the **Scheduled** trigger. Use an advanced daily schedule if needed to set the exact time and timezone. Save, confirm each trigger is active, and check the next run time.

| Job | Schedule | Timezone |
| --- | --- | --- |
| `train-trip-generator` | Daily at 6:00 a.m. | `America/Costa_Rica` |
| ETL / `train-service-refresh` | Daily at 6:15 a.m. | `America/Costa_Rica` |

The 15-minute spacing gives the generator time to finish a normal run. The jobs have separate schedules and no task dependency across jobs. If a generator run commits after ETL has already read the source, that trip can be picked up by the next ETL run as long as it meets the watermark filter. Review the first scheduled pair in run history and capture the generator output, ETL task states, and the updated Gold row. [Lakeflow schedule configuration](https://docs.databricks.com/aws/en/jobs/scheduled)

## 9. End-to-end validation and operational checks

### 9.1 Original manual milestone

After initially loading five trips into Bronze, update trip 105 and insert trip 106 in PostgreSQL. Run Bronze, Silver, and Gold. Trip 105 should become Late with 12 minutes of delay. Total rows should rise from five to six. Rerun ETL against the same source data and verify that the count and unique trip IDs stay stable.

| Trip | Route | Service date | Delay | Performance status |
| --- | --- | --- | --- | --- |
| 101 | Central Line | 2026-12-01 | 2 min | On time |
| 102 | Central Line | 2026-12-01 | 9 min | Late |
| 103 | Pacific Line | 2026-12-01 | — | Canceled |
| 104 | Pacific Line | 2026-12-01 | 5 min | On time |
| 105 | Central Line | 2026-12-01 | 12 min | Late |
| 106 | Pacific Line | 2026-12-02 | — | In progress |

The six-trip baseline has two on-time arrivals out of four completed trips, or **50%**, an average of **7 minutes** across completed trips, and **one cancellation**.

### 9.2 Automated trip checkpoint

1. Run the generator independently and record the returned `trip_id`. The first successful run returned `107`.
2. Before running ETL, compare the source and Gold counts. The observed checkpoint was **Lakebase 7, Gold 6**, which shows the generator wrote to the source while Gold still held the previous batch.
3. Run the separate ETL job and confirm all three tasks succeed. Query Gold and inspect the hosted API. The hosted API subsequently returned **seven rows**, including trip 107 as Pacific Line, service date December 4, 2026, `in_progress`, with a null delay.
4. Click **Refresh** on the deployed dashboard. At that checkpoint the expected values were **7 total trips** and **50% on time** because trip 107 increased the total without changing the four completed trips. The data change was available through the existing deployment.
5. Repeat the source-to-dashboard check with the next generated trip. Use the latest task output instead of relying on the historical count of seven.

```sql
SELECT 'Lakebase' AS layer, COUNT(*) AS trips
FROM rail_source.rail_ops.train_trips
UNION ALL
SELECT 'Bronze', COUNT(*) FROM rail_analytics.bronze.train_trips
UNION ALL
SELECT 'Silver', COUNT(*) FROM rail_analytics.silver.train_trips
UNION ALL
SELECT 'Gold', COUNT(*) FROM rail_analytics.gold.train_service_performance;

SELECT trip_id, route_name, service_date, performance_status, delay_minutes
FROM rail_analytics.gold.train_service_performance
WHERE trip_id = 107;

SELECT trip_id, COUNT(*) AS copies
FROM rail_analytics.gold.train_service_performance
GROUP BY trip_id
HAVING COUNT(*) > 1;
```

The duplicate query should return zero rows. Source and Bronze or Silver counts may diverge for a pending ETL run or Silver validation failures. Compare by trip ID to locate the stage rather than treating all count differences as load failures.

### 9.3 Troubleshooting

| Symptom | Layer | What fixed it or what to inspect |
| --- | --- | --- |
| `PARSE_SYNTAX_ERROR` near `trips` | Notebook | Confirm the cell language. Run Spark DataFrame code in Python, or use `%sql` for validation queries |
| `No suitable driver` | JDBC | Use the Unity Catalog JDBC connection with a configured PostgreSQL driver and JDBC URL |
| JDBC connection not visible | Unity Catalog | Check Catalog Explorer's Connections section, effective name and privileges. An existing connection appeared in the connection listing |
| JDBC `OAuth: User is not authorized` | PostgreSQL / ETL | Verify the job's actual notebook path. The cutover used `rail_source` on serverless compute, replacing the path that relied on the manually supplied credential |
| `rail_source` has no `rail_ops` | Source catalog | Confirm the selected project, branch and database. Verify `rail_ops` exists in Lakebase and the querying identity can see it |
| `valid_trips` or `silver` is undefined | PySpark | Run the Silver notebook in order in the same session |
| `server/.env.local: not found` | Local shell | Confirm the working directory and the file's exact path with `ls -l` |
| `fetch failed` / `ENOTFOUND` | Backend network | The placeholder workspace hostname caused the observed error. Use the actual Databricks workspace HTTPS URL |
| OAuth HTTP 403, `all-apis` scope unassigned | Backend OAuth | Request `sql:read:restricted-query` with the matching scoped secret |
| `INSUFFICIENT_PERMISSIONS` for `USE CATALOG` | Unity Catalog | Confirm the service principal has catalog and schema usage plus table SELECT. Also check warehouse **Can use** |
| Dashboard loads but shows previous records | Jobs or API | Compare source, Bronze, Silver, Gold and the hosted API, in that order. Refresh the dashboard after Gold advances |
| Local API works but hosted API fails | Vercel | Verify project root `app`, correct deployment environment variables, redeployment after changes, function logs, and network access to the workspace |

## 10. Power BI setup and verification

Power BI is an independent BI consumer of Gold. The steps below define the intended configuration and validation. A completed Power BI report has yet to be confirmed.

1. In Databricks, open the designated **SQL Warehouse → Connection details** and copy its **Server Hostname** and **HTTP Path**. The hostname and HTTP path belong to the same warehouse. Power BI connects with its own authorized identity.
2. In Power BI Desktop, choose the **Databricks** connector listed for your workspace environment. Enter the hostname and HTTP path and authenticate with an approved identity that can use the warehouse and read Gold.
3. In Navigator, select `rail_analytics → gold → train_service_performance`. Choose **Import** for a compact portfolio report with explicit refresh or **DirectQuery** to have report queries use the warehouse. Check that service date is Date, trip ID is a whole number, and delay is numeric with blanks preserved.
4. Add the measures below against the selected table. Build KPI cards for on-time rate, average delay, and cancellations. Use route and service date as slicers or visual axes. A matrix grouped by route and date with late trips and cancellations answers the project question directly.
5. Verify the six-trip baseline against the values in section 9 or compare against current Gold if data has advanced. If publishing an Import report, configure Power BI Service credentials and schedule its refresh after the Databricks ETL. Validate an actual refresh before marking Power BI complete. [Databricks Power BI Desktop connection guide](https://docs.databricks.com/aws/en/partners/bi/power-bi/desktop)

```dax
Total Trips = COUNTROWS('train_service_performance')

Completed Trips =
CALCULATE(
    [Total Trips],
    'train_service_performance'[performance_status] IN { "on_time", "late" }
)

On-Time Trips =
CALCULATE(
    [Total Trips],
    'train_service_performance'[performance_status] = "on_time"
)

On-Time Rate = DIVIDE([On-Time Trips], [Completed Trips])

Late Trips =
CALCULATE(
    [Total Trips],
    'train_service_performance'[performance_status] = "late"
)

Cancellations =
CALCULATE(
    [Total Trips],
    'train_service_performance'[performance_status] = "canceled"
)

Average Delay (Minutes) =
CALCULATE(
    AVERAGE('train_service_performance'[delay_minutes]),
    'train_service_performance'[performance_status] IN { "on_time", "late" }
)
```

Enter each as an individual measure. Format **On-Time Rate** as a percentage.

## 11. Git, ACE, and handoff

The project used VS Code, Git Bash and ACE to plan and check changes. The ACE scaffold was initialized at the project root using the npm-based framework workflow. ACE was used for read-only analysis, planning with `docs/planning/implementation_plan.md`, implementation, testing, and handoff in `docs/context/ACTIVE_CONTEXT.md`. When updating the plan, the implementation moved directly to live Gold data and dropped its proposed sample-data task. Synthetic records are generated in PostgreSQL while data shown in the app comes from Gold.

The original local branch was `master`, with `main` the GitHub default. The notebooks were uploaded as an early bulk milestone. Later ACE prompts instructed the agent to stage the files for each feature, inspect the staged diff, run relevant checks, and commit locally. The project owner handles pushes. Keep local credentials, `node_modules/`, generated `dist/`, `.vercel/`, and unrelated scaffold noise out of the feature commits.

| Recorded commit | Milestone |
| --- | --- |
| `53e9861` | Add JDBC ingestion and incremental Bronze load |
| `05ac21c` | Data Cleaned |
| `9998828` | Implement and verify live Databricks Gold API |
| `fbb2f12` | Build React dashboard for live Gold data |
| `044e60c` | Prepare train dashboard for Vercel deployment |
| `f58e765` | Add retry-safe train trip generator |
| `522aab9` | Read Lakebase source through Unity Catalog |

The last five hashes come from ACE's local execution reports. The GitHub default branch inspected for this guide contained the original JDBC notebook plus the Silver and Gold notebooks. The later app files and the tested Bronze and Vercel commit references were unavailable there. The deployed application and successfully run workspace notebook have their own verification evidence. Compare local `git log --oneline` and the remote branches before relying on the public repo as a reproduction source for the later milestones.

Useful local checks before an owner-controlled push:

```bash
git status --short
git log --oneline -8
git diff --cached --name-only
git remote -v
git branch -vv
```

For a new ACE implementation prompt, ask for the verification steps and a local commit with a milestone-specific message after the checks pass. For example, an ACE task that adds this guide to the repo can stage the guide after checking relative links and then commit it as `Document train analytics architecture and operations`. A Git push remains a separate owner action.

## 12. Certification practice and demonstration

| Topic | What this project demonstrates |
| --- | --- |
| Ingestion | PostgreSQL connectivity, JDBC driver and connection configuration, Lakebase catalog registration, initial Delta load, timestamp watermark and merge |
| Transformation and modeling | PySpark filtering and join, business-rule implementation, timestamp arithmetic, Bronze–Silver–Gold design, trip-level BI table |
| Lakeflow Jobs | Task dependencies, independent job schedules, job parameters, run-as identities, execution history and retry semantics |
| Governance and security | Unity Catalog catalog/schema/table permissions, warehouse access, scoped OAuth, separation of PostgreSQL and dashboard identities |
| Troubleshooting and quality | Trace a missing record through each layer, distinguish OAuth from object grants, check idempotency and compare deployed API data |
| Delivery practices | Isolated Git milestones, tests and production build, environment-specific deployment, external app consumption of Gold |

To present the project, show a generator job result with the new trip ID, query Lakebase and Gold before refreshing, run the separate ETL job, and then show the same ID in the hosted dashboard. Close with the read-only OAuth scope, the three Gold grants, and the response from the hosted API. This sequence demonstrates where the record enters the system, where it is transformed, and how an external application reads it.

### References and evidence

- [Source repository](https://github.com/BryanHE24/Trains_analytics_databricks_project), including the original notebooks inspected on `main`.
- [Hosted React dashboard](https://trainanalytics.vercel.app/) and [its Gold API](https://trainanalytics.vercel.app/api/train-performance).
- Project setup reports, local test summaries, and the observed generator and SQL outputs recorded during the build.
- [Databricks JDBC connections](https://docs.databricks.com/aws/en/connect/jdbc-connection), [Lakebase registration](https://docs.databricks.com/aws/en/oltp/projects/register-uc), and [Lakebase SDK authentication](https://docs.databricks.com/aws/en/oltp/projects/external-apps-connect).
- [Databricks OAuth M2M](https://docs.databricks.com/aws/en/dev-tools/auth/oauth-m2m), [scope modifiers](https://docs.databricks.com/aws/en/dev-tools/auth/scope-modifiers), and [SQL Statement Execution](https://docs.databricks.com/aws/en/dev-tools/sql-execution-tutorial).
- [Lakeflow schedules](https://docs.databricks.com/aws/en/jobs/scheduled), [dynamic values](https://docs.databricks.com/aws/en/jobs/dynamic-value-references), and [Power BI connection](https://docs.databricks.com/aws/en/partners/bi/power-bi/desktop).
- [Vercel Vite](https://vercel.com/docs/frameworks/frontend/vite), [environment variables](https://vercel.com/docs/environment-variables), and [function duration](https://vercel.com/docs/functions/configuring-functions/duration).
