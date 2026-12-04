from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import types
import unittest

NOTEBOOK_PATH = (
    Path(__file__).resolve().parent.parent / "Notebooks" / "00_generate_trips.ipynb"
)


def load_notebook_helpers():
    """Load Cell 4 helper definitions directly from Notebooks/00_generate_trips.ipynb."""
    nb = json.loads(NOTEBOOK_PATH.read_text(encoding="utf-8"))
    code_cells = [c for c in nb["cells"] if c.get("cell_type") == "code"]
    helper_cell = next(
        c for c in code_cells if "def generate_trip_for_batch(" in "".join(c["source"])
    )
    namespace = {}
    exec("".join(helper_cell["source"]), namespace)
    return namespace


class FakePostgresCursor:
    def __init__(self, db):
        self.db = db
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql, params=None):
        normalized = " ".join(sql.split())
        self.db.executed.append((normalized, params))

        if normalized.startswith("SELECT to_regclass(%s)"):
            assert params == ("rail_ops.trip_generation_batches",)
            self._rows = [
                ("rail_ops.trip_generation_batches",)
                if self.db.batches_table_exists
                else (None,)
            ]
            return

        if normalized.startswith("CREATE TABLE IF NOT EXISTS rail_ops.trip_generation_batches"):
            self.db.batches_table_exists = True
            self._rows = []
            return

        if normalized.startswith("INSERT INTO rail_ops.trip_generation_batches (batch_id)"):
            batch_id = params[0]
            if batch_id in self.db.batches:
                self._rows = []
            else:
                self.db.batches[batch_id] = None
                self._rows = [(batch_id,)]
            return

        if normalized.startswith("SELECT b.trip_id, t.route_id"):
            batch_id = params[0]
            trip_id = self.db.batches.get(batch_id)
            trip = next((t for t in self.db.trips if t["trip_id"] == trip_id), None)
            if trip:
                route_name = dict(self.db.routes).get(trip["route_id"])
                self._rows = [
                    (
                        trip["trip_id"],
                        trip["route_id"],
                        route_name,
                        trip["service_status"],
                        trip["scheduled_arrival"],
                        trip["actual_arrival"],
                        trip["updated_at"],
                    )
                ]
            else:
                self._rows = [(trip_id, None, None, None, None, None, None)]
            return

        if normalized == "SELECT route_id, route_name FROM rail_ops.routes ORDER BY route_id":
            self._rows = list(self.db.routes)
            return

        if "FROM information_schema.columns" in normalized:
            assert params == ("rail_ops", "train_trips")
            self._rows = list(self.db.trip_columns)
            return

        if normalized.startswith("SELECT pg_advisory_xact_lock(hashtext(%s))"):
            self._rows = [(None,)]
            return

        if normalized.startswith("SELECT COALESCE(MAX(trip_id), %s) + 1 FROM rail_ops.train_trips"):
            base_id = params[0]
            max_id = max((t["trip_id"] for t in self.db.trips), default=base_id)
            self._rows = [(max_id + 1,)]
            return

        if normalized.startswith("INSERT INTO rail_ops.train_trips ("):
            col_part = normalized.split("(", 1)[1].split(")", 1)[0]
            columns = [c.strip() for c in col_part.split(",")]
            assert "updated_at" not in columns, "PostgreSQL must assign updated_at"
            assert params is not None and len(params) == len(columns)

            record = dict(zip(columns, params))
            if "trip_id" not in record:
                self.db.auto_trip_seq += 1
                record["trip_id"] = self.db.auto_trip_seq
            record["updated_at"] = datetime(2026, 12, 4, 22, 0, 0, tzinfo=timezone.utc)
            self.db.trips.append(record)
            self._rows = [
                (
                    record["trip_id"],
                    record["route_id"],
                    record["scheduled_arrival"],
                    record["actual_arrival"],
                    record["service_status"],
                    record["updated_at"],
                )
            ]
            return

        if normalized.startswith("UPDATE rail_ops.trip_generation_batches SET trip_id = %s WHERE batch_id = %s"):
            trip_id, batch_id = params
            self.db.batches[batch_id] = trip_id
            self._rows = []
            return

        raise AssertionError(f"Unexpected SQL: {normalized}")

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class FakePostgresConnection:
    def __init__(self, *, trip_id_identity=True, include_scheduled_departure=False):
        self.routes = [(1, "Central Line"), (2, "Pacific Line")]
        self.trips = []
        self.batches = {}
        self.batches_table_exists = False
        self.auto_trip_seq = 106
        self.executed = []
        self.trip_columns = [
            (
                "trip_id",
                "NO",
                "nextval('rail_ops.train_trips_trip_id_seq')" if trip_id_identity else None,
                "YES" if trip_id_identity else "NO",
            ),
            ("route_id", "NO", None, "NO"),
            ("scheduled_arrival", "NO", None, "NO"),
            ("actual_arrival", "YES", None, "NO"),
            ("service_status", "NO", None, "NO"),
            ("updated_at", "NO", "now()", "NO"),
        ]
        if include_scheduled_departure:
            self.trip_columns.insert(2, ("scheduled_departure", "NO", None, "NO"))

    @contextmanager
    def transaction(self):
        snapshot_trips = list(self.trips)
        snapshot_batches = dict(self.batches)
        try:
            yield
        except Exception:
            self.trips = snapshot_trips
            self.batches = snapshot_batches
            raise

    def cursor(self):
        return FakePostgresCursor(self)


class TestGenerateTripsNotebook(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.helpers = load_notebook_helpers()

    def test_validate_batch_id_rejects_empty_and_unresolved_templates(self):
        validate = self.helpers["validate_batch_id"]
        self.assertEqual(validate(" 987654321 "), "987654321")
        with self.assertRaises(ValueError):
            validate("")
        with self.assertRaises(ValueError):
            validate("{{job.run_id}}")

    def test_resolve_lakebase_connection_params_uses_oauth_identity_and_auto_resolves_host(self):
        resolve = self.helpers["resolve_lakebase_connection_params"]
        captured = {}

        def generate_database_credential(endpoint):
            captured["cred_endpoint"] = endpoint
            return types.SimpleNamespace(token="fresh-oauth-token-1h")

        def get_endpoint(name):
            captured["get_endpoint"] = name
            return types.SimpleNamespace(
                status=types.SimpleNamespace(
                    hosts=types.SimpleNamespace(host="ep-rail-prod.database.cloud.databricks.com")
                )
            )

        fake_client = types.SimpleNamespace(
            current_user=types.SimpleNamespace(
                me=lambda: types.SimpleNamespace(user_name="sp-app-client-uuid")
            ),
            postgres=types.SimpleNamespace(
                generate_database_credential=generate_database_credential,
                get_endpoint=get_endpoint,
            ),
        )

        params = resolve(
            workspace_client=fake_client,
            endpoint_name="projects/p1/branches/b1/endpoints/e1",
            database="rail_db",
        )
        self.assertEqual(captured["cred_endpoint"], "projects/p1/branches/b1/endpoints/e1")
        self.assertEqual(captured["get_endpoint"], "projects/p1/branches/b1/endpoints/e1")
        self.assertEqual(params["host"], "ep-rail-prod.database.cloud.databricks.com")
        self.assertEqual(params["port"], 5432)
        self.assertEqual(params["dbname"], "rail_db")
        self.assertEqual(params["user"], "sp-app-client-uuid")
        self.assertEqual(params["password"], "fresh-oauth-token-1h")
        self.assertEqual(params["sslmode"], "require")

    def test_synthetic_trips_satisfy_silver_valid_trips_rules(self):
        build_trip = self.helpers["build_synthetic_trip"]
        routes = [(1, "Central Line"), (2, "Pacific Line")]
        ref_time = datetime(2026, 12, 4, 18, 30, 0, tzinfo=timezone.utc)

        seen_statuses = set()
        for i in range(40):
            trip = build_trip(f"run-{i}", routes, reference_time=ref_time)
            self.assertIn(trip["route_id"], {1, 2})
            self.assertIsNotNone(trip["scheduled_arrival"])
            seen_statuses.add(trip["service_status"])

            if trip["service_status"] == "completed":
                self.assertIsNotNone(trip["actual_arrival"])
                self.assertGreaterEqual(trip["actual_arrival"], trip["scheduled_arrival"])
            else:
                self.assertIn(trip["service_status"], {"canceled", "in_progress"})
                self.assertIsNone(trip["actual_arrival"])

        self.assertTrue({"completed", "canceled", "in_progress"}.issubset(seen_statuses))

    def test_retry_same_batch_id_inserts_exactly_one_trip_and_lets_postgres_assign_updated_at(self):
        run_batch = self.helpers["generate_trip_for_batch"]
        conn = FakePostgresConnection(trip_id_identity=True)

        first = run_batch(conn, batch_id="777001")
        second = run_batch(conn, batch_id="777001")

        self.assertEqual(first["status"], "inserted")
        self.assertEqual(second["status"], "already_exists")
        self.assertEqual(first["trip_id"], second["trip_id"])
        self.assertEqual(len(conn.trips), 1)
        self.assertIsNotNone(first["updated_at"])

        # A distinct batch_id inserts a second trip
        third = run_batch(conn, batch_id="777002")
        self.assertEqual(third["status"], "inserted")
        self.assertNotEqual(third["trip_id"], first["trip_id"])
        self.assertEqual(len(conn.trips), 2)

        # Verify parameterized SQL and no updated_at passed in INSERT
        insert_stmts = [
            (sql, params)
            for sql, params in conn.executed
            if sql.startswith("INSERT INTO rail_ops.train_trips")
        ]
        self.assertEqual(len(insert_stmts), 2)
        for sql, params in insert_stmts:
            self.assertNotIn("updated_at", sql.split("RETURNING", 1)[0])
            self.assertIn("%s", sql)
            self.assertIsNotNone(params)

    def test_manual_trip_id_and_scheduled_departure_column_supported(self):
        run_batch = self.helpers["generate_trip_for_batch"]
        conn = FakePostgresConnection(
            trip_id_identity=False, include_scheduled_departure=True
        )

        res = run_batch(conn, batch_id="888001")
        self.assertEqual(res["status"], "inserted")
        self.assertEqual(res["trip_id"], 101)
        self.assertEqual(len(conn.trips), 1)
        self.assertIn("scheduled_departure", conn.trips[0])


if __name__ == "__main__":
    unittest.main()
