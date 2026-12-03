const STATUS_CONFIG = {
  on_time: { label: "On time", tone: "on-time" },
  late: { label: "Late", tone: "late" },
  canceled: { label: "Canceled", tone: "canceled" },
  in_progress: { label: "In progress", tone: "in-progress" },
};

export function calculatePerformanceMetrics(trips) {
  const safeTrips = Array.isArray(trips) ? trips : [];
  let onTimeCount = 0;
  let lateCount = 0;

  for (const trip of safeTrips) {
    if (trip?.performance_status === "on_time") {
      onTimeCount += 1;
    } else if (trip?.performance_status === "late") {
      lateCount += 1;
    }
  }

  const completedCount = onTimeCount + lateCount;
  const onTimeRate =
    completedCount === 0 ? null : (onTimeCount / completedCount) * 100;

  return {
    totalTrips: safeTrips.length,
    onTimeCount,
    lateCount,
    completedCount,
    onTimeRate,
  };
}

export function formatOnTimeRate(onTimeRate) {
  if (onTimeRate === null || onTimeRate === undefined || !Number.isFinite(onTimeRate)) {
    return "—";
  }
  const rounded = Math.round(onTimeRate * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function formatDelay(delayMinutes) {
  if (delayMinutes === null || delayMinutes === undefined) {
    return "—";
  }
  const numeric = Number(delayMinutes);
  if (!Number.isFinite(numeric)) {
    return "—";
  }
  const formatted = Number.isInteger(numeric)
    ? String(numeric)
    : numeric.toFixed(1).replace(/\.0$/, "");
  return `${formatted} min`;
}

export function formatStatus(status) {
  const normalized = String(status ?? "").trim().toLowerCase();
  if (STATUS_CONFIG[normalized]) {
    return STATUS_CONFIG[normalized];
  }
  if (!normalized) {
    return { label: "Unknown", tone: "neutral" };
  }
  const label = normalized
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return { label, tone: "neutral" };
}
