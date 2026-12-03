import { useCallback, useEffect, useState } from "react";
import {
  calculatePerformanceMetrics,
  formatDelay,
  formatOnTimeRate,
  formatStatus,
} from "./metrics.js";

const API_ENDPOINT = "/api/train-performance";

export default function App() {
  const [trips, setTrips] = useState([]);
  const [status, setStatus] = useState("loading");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);

  const loadTrips = useCallback(async ({ silent = false } = {}) => {
    if (silent) {
      setIsRefreshing(true);
    } else {
      setStatus("loading");
    }
    setErrorMessage("");

    try {
      const response = await fetch(API_ENDPOINT, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });

      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        const message =
          payload?.error?.message ||
          `Unable to load Gold performance data (HTTP ${response.status}).`;
        throw new Error(message);
      }

      if (!payload || !Array.isArray(payload.trips)) {
        throw new Error("Received an unexpected response format from the API.");
      }

      setTrips(payload.trips);
      setLastUpdated(new Date());
      setStatus("ready");
    } catch (error) {
      setErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : "Unable to load train service performance."
      );
      setStatus("error");
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadTrips();
  }, [loadTrips]);

  const metrics = calculatePerformanceMetrics(trips);
  const formattedRate = formatOnTimeRate(metrics.onTimeRate);
  const rateSubtext =
    metrics.completedCount > 0
      ? `${metrics.onTimeCount} of ${metrics.completedCount} completed trips`
      : "No completed trips yet";

  return (
    <div className="page-shell">
      <main className="dashboard">
        <header className="dashboard-header">
          <div className="header-copy">
            <div className="eyebrow">
              <span className="live-dot" aria-hidden="true" />
              <span>Gold Layer · Live Service Feed</span>
            </div>
            <h1>Train Service Performance</h1>
            <p className="subtitle">
              Real-time trip punctuality from{" "}
              <code>rail_analytics.gold.train_service_performance</code>
            </p>
          </div>

          <div className="header-actions">
            {lastUpdated && (
              <span className="updated-at">
                Updated{" "}
                {lastUpdated.toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
            )}
            <button
              type="button"
              className="refresh-button"
              onClick={() => loadTrips({ silent: status === "ready" })}
              disabled={status === "loading" || isRefreshing}
            >
              {status === "loading" || isRefreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </header>

        <section className="kpi-grid" aria-label="Service summary metrics">
          <article className="surface-card kpi-card">
            <span className="card-label">Total trips</span>
            <p className="kpi-value" data-testid="total-trips">
              {status === "loading" ? "—" : metrics.totalTrips}
            </p>
            <p className="kpi-caption">
              {status === "loading"
                ? "Querying Databricks SQL warehouse…"
                : "Verified records in Gold"}
            </p>
          </article>

          <article className="surface-card kpi-card">
            <span className="card-label">On-time rate</span>
            <p className="kpi-value" data-testid="on-time-rate">
              {status === "loading" ? "—" : formattedRate}
            </p>
            <p className="kpi-caption">
              {status === "loading"
                ? "Calculating from completed trips…"
                : rateSubtext}
            </p>
          </article>
        </section>

        <section className="surface-card table-card" aria-label="Trip records">
          <div className="table-card-header">
            <div>
              <h2>Trip records</h2>
              <p className="table-subtitle">
                Ordered by trip ID · missing delays displayed as —
              </p>
            </div>
            {status === "ready" && (
              <span className="row-pill">
                {metrics.totalTrips}{" "}
                {metrics.totalTrips === 1 ? "trip" : "trips"}
              </span>
            )}
          </div>

          {status === "loading" && (
            <div className="state-panel" role="status" aria-live="polite">
              <div className="spinner" aria-hidden="true" />
              <p className="state-title">Loading live Gold records…</p>
              <p className="state-detail">
                Connecting to the Databricks SQL warehouse via{" "}
                <code>/api/train-performance</code>.
              </p>
            </div>
          )}

          {status === "error" && (
            <div className="state-panel state-error" role="alert">
              <p className="state-title">Could not load train performance data</p>
              <p className="state-detail">{errorMessage}</p>
              <button
                type="button"
                className="retry-button"
                onClick={() => loadTrips()}
              >
                Try again
              </button>
            </div>
          )}

          {status === "ready" && trips.length === 0 && (
            <div className="state-panel" role="status">
              <p className="state-title">No trip records available</p>
              <p className="state-detail">
                The Gold table returned zero rows. Refresh after the next
                pipeline run.
              </p>
            </div>
          )}

          {status === "ready" && trips.length > 0 && (
            <div className="table-scroll">
              <table className="trips-table">
                <thead>
                  <tr>
                    <th scope="col">Trip ID</th>
                    <th scope="col">Route</th>
                    <th scope="col">Service Date</th>
                    <th scope="col" className="numeric-col">
                      Delay
                    </th>
                    <th scope="col" className="status-col">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {trips.map((trip) => {
                    const statusMeta = formatStatus(trip.performance_status);
                    const delayText = formatDelay(trip.delay_minutes);
                    const isNullDelay = delayText === "—";

                    return (
                      <tr key={String(trip.trip_id)}>
                        <td className="trip-id-cell">{trip.trip_id}</td>
                        <td className="route-cell">{trip.route_name ?? "—"}</td>
                        <td className="date-cell">{trip.service_date ?? "—"}</td>
                        <td
                          className={`numeric-col delay-cell${
                            isNullDelay ? " muted-value" : ""
                          }`}
                        >
                          {delayText}
                        </td>
                        <td className="status-col">
                          <span
                            className={`status-badge status-${statusMeta.tone}`}
                          >
                            <span
                              className="status-dot"
                              aria-hidden="true"
                            />
                            {statusMeta.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
