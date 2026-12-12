import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import fetch_odds as scanner


class ScannerTests(unittest.TestCase):
    def test_budget_and_reserve(self):
        now = datetime(2026, 12, 1, 7, 17, tzinfo=timezone.utc)
        self.assertEqual(scanner.scan_budget(500, now, False), 5)
        self.assertEqual(scanner.scan_budget(500, now, True), 40)
        self.assertEqual(scanner.scan_budget(10, now, False), 0)
        self.assertEqual(scanner.scan_budget(10, now, True), 0)
        remaining = 500
        for day in range(1, 32):
            for hour in scanner.SCAN_HOURS:
                slot = now.replace(day=day, hour=hour)
                budget = scanner.scan_budget(remaining, slot, slot.weekday() == 6 and hour == 7)
                self.assertGreaterEqual(budget, 0)
                remaining -= budget
                self.assertGreaterEqual(remaining, scanner.QUOTA_RESERVE)

    def test_next_slot(self):
        now = datetime(2026, 12, 9, 18, 0, tzinfo=timezone.utc)
        self.assertEqual(scanner.next_scan(now), datetime(2026, 12, 10, 7, 17, tzinfo=timezone.utc))

    def test_failed_collection_keeps_cache_without_marking_fresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp) / "cache" / "odds.json"
            out = Path(tmp) / "site" / "odds.json"
            cache.parent.mkdir()
            now = datetime.now(timezone.utc)
            past = (now - timedelta(hours=2)).isoformat()
            event = {"id": "test", "time": (now + timedelta(days=1)).isoformat()}
            original = {"snapshots": {"soccer_epl": {"updated_at": past, "events": [event]}},
                        "last_success": past}
            cache.write_text(json.dumps(original))
            with patch.multiple(scanner, CACHE=cache, OUT=out, API_KEY="test"), \
                 patch.object(scanner, "active_soccer_sports", return_value=([], {}, "failure")):
                scanner.main()
            result = json.loads(out.read_text())
            self.assertEqual(result["generated_at"], past)
            self.assertIsNotNone(result["error"])
            self.assertEqual(result["events"], [{**event, "collected_at": past}])
            self.assertEqual(result["api_status"], "unavailable")
            self.assertEqual(result["competitions"][0]["status"], "cached")
            saved = json.loads(cache.read_text())
            self.assertEqual(saved["snapshots"], original["snapshots"])
            self.assertEqual(saved["last_success"], past)
            self.assertEqual(len(saved["history"]), 1)
            self.assertEqual(result["scan_history"][0]["errors"], 1)

    def test_expired_snapshot_is_excluded_but_retained(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp) / "cache" / "odds.json"
            out = Path(tmp) / "site" / "odds.json"
            cache.parent.mkdir()
            now = datetime.now(timezone.utc)
            past = (now - timedelta(hours=25)).isoformat()
            event = {"id": "test", "time": (now + timedelta(days=1)).isoformat()}
            original = {"snapshots": {"soccer_epl": {"updated_at": past, "events": [event]}},
                        "last_success": past}
            cache.write_text(json.dumps(original))
            with patch.multiple(scanner, CACHE=cache, OUT=out, API_KEY="test"), \
                 patch.object(scanner, "active_soccer_sports", return_value=([], {}, "failure")):
                scanner.main()
            result = json.loads(out.read_text())
            self.assertEqual(result["events"], [])
            self.assertEqual(result["competitions"][0]["status"], "stale")
            saved = json.loads(cache.read_text())
            self.assertEqual(saved["snapshots"], original["snapshots"])
            self.assertEqual(saved["last_success"], past)
            self.assertEqual(len(saved["history"]), 1)
            self.assertEqual(result["scan_history"][0]["errors"], 1)

    def test_invalid_api_response_is_not_a_success(self):
        with patch.object(scanner, "request_json", return_value=({"unexpected": True}, {}, None)):
            events, quota, error = scanner.fetch_sport("Test", "soccer_epl")
        self.assertEqual(events, [])
        self.assertIsNotNone(error)

    def test_rotation_covers_core_and_secondary(self):
        sports = [(key, key) for key in scanner.PRIORITY] + [
            ("Secondary " + str(i), "secondary_" + str(i)) for i in range(6)]
        snapshots = {}
        selected = set()
        for i in range(3):
            batch = scanner.select_sports(sports, snapshots, 5, False)
            self.assertEqual(len(batch), 5)
            self.assertEqual(sum(key in scanner.PRIORITY for _, key in batch), 3)
            selected.update(key for _, key in batch)
            for _, key in batch:
                snapshots[key] = {"updated_at": "2026-12-09T0" + str(i) + ":00:00+00:00"}
        self.assertEqual(selected, {key for _, key in sports})
        self.assertEqual(len(scanner.select_sports(sports, snapshots, 0, False)), 0)
        self.assertEqual(len(scanner.select_sports(sports, snapshots, 40, True)), len(sports))

    def test_timezone_required_for_timestamps(self):
        self.assertIsNone(scanner.parse_iso("2026-12-09T08:00:00"))
        self.assertIsNone(scanner.parse_iso("invalid"))
        self.assertIsNotNone(scanner.parse_iso("2026-12-09T08:00:00Z"))

    def test_catalogue_retries_temporary_failure(self):
        responses = [(None, {}, "sports: TimeoutError"),
                     ([{"key": "soccer_epl", "active": True, "group": "Soccer"}],
                      {"remaining": "341"}, None)]
        with patch.object(scanner, "request_json", side_effect=responses) as req, \
             patch.object(scanner.time, "sleep"):
            sports, quota, error = scanner.active_soccer_sports()
        self.assertEqual(req.call_count, 2)
        self.assertEqual(sports, [("soccer_epl", "soccer_epl")])
        self.assertIsNone(error)

    def test_catalogue_does_not_retry_authentication_failure(self):
        with patch.object(scanner, "request_json", return_value=(None, {}, "sports: API 401")) as req:
            sports, quota, error = scanner.active_soccer_sports()
        self.assertEqual(req.call_count, 1)
        self.assertEqual(sports, [])
        self.assertIsNotNone(error)

    def test_invalid_catalogue_item(self):
        with patch.object(scanner, "request_json", return_value=([None], {}, None)):
            sports, _, error = scanner.active_soccer_sports()
        self.assertEqual(sports, [])
        self.assertIsNotNone(error)

    def test_invalid_event_item_is_not_success(self):
        with patch.object(scanner, "request_json", return_value=([None], {}, None)):
            events, _, error = scanner.fetch_sport("Test", "soccer_epl")
        self.assertEqual(events, [])
        self.assertIsNotNone(error)

    def test_nonfinite_numbers_are_rejected(self):
        now = datetime.now(timezone.utc)
        event = {"id": "test", "home_team": "A", "away_team": "B",
                 "commence_time": (now + timedelta(hours=2)).isoformat(),
                 "bookmakers": [{"key": "winamax_fr", "markets": [{"key": "h2h",
                     "outcomes": [{"name": "A", "price": "NaN"}, {"name": "B", "price": 3},
                                  {"name": "Draw", "price": 3}]}]}]}
        self.assertIsNone(scanner.normalize_event(event, "Test", now))
        self.assertIsNone(scanner.normalize_event(None, "Test", now))
        event["bookmakers"] = [None, {"key": "winamax_fr", "markets": None}]
        self.assertIsNone(scanner.normalize_event(event, "Test", now))

    def test_atomic_write_preserves_previous_valid_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data.json"
            scanner.atomic_json(path, {"valid": True})
            with self.assertRaises(ValueError):
                scanner.atomic_json(path, {"invalid": float("nan")})
            self.assertEqual(json.loads(path.read_text()), {"valid": True})
            self.assertFalse(path.with_suffix(".json.tmp").exists())

    def test_http_error_does_not_expose_body(self):
        from urllib.error import HTTPError
        from io import BytesIO
        error = HTTPError("https://example.invalid/?secret=test", 403, "Forbidden", {},
                          BytesIO(b"private response data"))
        with patch.object(scanner, "urlopen", side_effect=error):
            _, _, message = scanner.request_json("https://example.invalid/", "Test")
        self.assertEqual(message, "Test: API 403")


class ManualQuotaTests(unittest.TestCase):
    def test_manual_budget(self):
        now = datetime.now(timezone.utc)
        for credits, expected in [(0, 0), (1, 1), (4, 4), (5, 5), (500, 5)]:
            self.assertEqual(scanner.scan_budget(credits, now, False, manual=True), expected)


if __name__ == "__main__":
    unittest.main()
