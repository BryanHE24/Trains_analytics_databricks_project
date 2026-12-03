import test from "node:test";
import assert from "node:assert/strict";
import {
  calculatePerformanceMetrics,
  formatDelay,
  formatOnTimeRate,
  formatStatus,
} from "../src/metrics.js";

test("calculatePerformanceMetrics computes total trips and on_time / (on_time + late) across mixed statuses", () => {
  const trips = [
    { trip_id: 101, performance_status: "on_time", delay_minutes: 0 },
    { trip_id: 102, performance_status: "on_time", delay_minutes: 3 },
    { trip_id: 103, performance_status: "canceled", delay_minutes: null },
    { trip_id: 104, performance_status: "late", delay_minutes: 8 },
    { trip_id: 105, performance_status: "late", delay_minutes: 12 },
    { trip_id: 106, performance_status: "in_progress", delay_minutes: null },
  ];

  const metrics = calculatePerformanceMetrics(trips);
  assert.deepEqual(metrics, {
    totalTrips: 6,
    onTimeCount: 2,
    lateCount: 2,
    completedCount: 4,
    onTimeRate: 50,
  });
  assert.equal(formatOnTimeRate(metrics.onTimeRate), "50%");
});

test("calculatePerformanceMetrics handles empty array and zero completed trips without NaN", () => {
  const empty = calculatePerformanceMetrics([]);
  assert.equal(empty.totalTrips, 0);
  assert.equal(empty.completedCount, 0);
  assert.equal(empty.onTimeRate, null);
  assert.equal(formatOnTimeRate(empty.onTimeRate), "—");

  const unfinishedOnly = calculatePerformanceMetrics([
    { trip_id: 201, performance_status: "canceled", delay_minutes: null },
    { trip_id: 202, performance_status: "in_progress", delay_minutes: null },
  ]);
  assert.equal(unfinishedOnly.totalTrips, 2);
  assert.equal(unfinishedOnly.completedCount, 0);
  assert.equal(unfinishedOnly.onTimeRate, null);
  assert.equal(formatOnTimeRate(unfinishedOnly.onTimeRate), "—");
});

test("formatOnTimeRate formats fractional percentages cleanly to one decimal", () => {
  assert.equal(formatOnTimeRate((2 / 3) * 100), "66.7%");
  assert.equal(formatOnTimeRate(100), "100%");
  assert.equal(formatOnTimeRate(0), "0%");
});

test("formatDelay displays dash for null/undefined and minutes for numeric values including zero", () => {
  assert.equal(formatDelay(null), "—");
  assert.equal(formatDelay(undefined), "—");
  assert.equal(formatDelay(0), "0 min");
  assert.equal(formatDelay(12), "12 min");
  assert.equal(formatDelay(12.5), "12.5 min");
});

test("formatStatus maps known Gold performance statuses cleanly", () => {
  assert.deepEqual(formatStatus("on_time"), {
    label: "On time",
    tone: "on-time",
  });
  assert.deepEqual(formatStatus("late"), { label: "Late", tone: "late" });
  assert.deepEqual(formatStatus("canceled"), {
    label: "Canceled",
    tone: "canceled",
  });
  assert.deepEqual(formatStatus("in_progress"), {
    label: "In progress",
    tone: "in-progress",
  });
});
