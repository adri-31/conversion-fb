"""Offline recovery and quota safety checks. No external requests."""
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fetch_odds as scanner


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.cache = root / "cache.json"
        self.out = root / "published.json"
        self.now = datetime.now(timezone.utc)
        self.old = (self.now - timedelta(hours=2)).isoformat()
        self.patch = patch.multiple(scanner, CACHE=self.cache, OUT=self.out, API_KEY="offline-fixture")
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.network = patch.object(scanner, "urlopen", side_effect=AssertionError("External request forbidden"))
        self.network.start()
        self.addCleanup(self.network.stop)

    def publish(self):
        scanner.main()
        return json.loads(self.out.read_text(encoding="utf-8"))

    def seed(self, history=None):
        value = {"snapshots": {"soccer_epl": {"updated_at": self.old, "events": []}},
                 "last_success": self.old, "history": history or []}
        self.cache.write_text(json.dumps(value), encoding="utf-8")
        return value

    def test_corrupted_cache_and_unavailable_service(self):
        self.cache.write_text("{", encoding="utf-8")
        with patch.object(scanner, "active_soccer_sports", return_value=([], {}, "offline")):
            data = self.publish()
        self.assertIsNone(data["generated_at"])
        self.assertEqual(data["events"], [])
        self.assertEqual(data["api_status"], "unavailable")
        self.assertEqual(json.loads(self.cache.read_text())["snapshots"], {})

    def test_missing_credential_does_not_call_service(self):
        self.seed()
        with patch.object(scanner, "API_KEY", ""), patch.object(scanner, "active_soccer_sports") as catalog:
            data = self.publish()
        catalog.assert_not_called()
        self.assertEqual(data["generated_at"], self.old)
        self.assertEqual(data["api_status"], "unavailable")

    def test_unknown_quota_stops_before_collection(self):
        self.seed()
        with patch.object(scanner, "active_soccer_sports", return_value=(
                [("Test", "soccer_epl")], {"remaining": "unknown"}, None)), \
                patch.object(scanner, "fetch_sport") as collect:
            data = self.publish()
        collect.assert_not_called()
        self.assertEqual(data["api_status"], "quota_unknown")
        self.assertEqual(data["generated_at"], self.old)

    def test_reserve_stops_before_collection(self):
        self.seed()
        with patch.object(scanner, "active_soccer_sports", return_value=(
                [("Test", "soccer_epl")], {"remaining": "10"}, None)), \
                patch.object(scanner, "fetch_sport") as collect:
            data = self.publish()
        collect.assert_not_called()
        self.assertEqual(data["api_status"], "quota_paused")

    def test_rate_limit_stops_further_requests_and_retains_cache(self):
        original = self.seed()
        sports = [("Test A", "soccer_epl"), ("Test B", "soccer_france_ligue_one")]
        with patch.object(scanner, "active_soccer_sports", return_value=(
                sports, {"remaining": "500"}, None)), \
                patch.object(scanner, "fetch_sport", return_value=([], {}, "Test: API 429")) as collect:
            data = self.publish()
        self.assertEqual(collect.call_count, 1)
        self.assertEqual(data["generated_at"], self.old)
        self.assertEqual(data["sports_scanned"], 0)
        self.assertEqual(json.loads(self.cache.read_text())["snapshots"], original["snapshots"])

    def test_history_is_bounded_even_after_failure(self):
        self.seed([{"attempted_at": str(i)} for i in range(90)])
        with patch.object(scanner, "active_soccer_sports", return_value=([], {}, "offline")):
            data = self.publish()
        self.assertEqual(len(data["scan_history"]), 70)
        self.assertEqual(data["scan_history"][0]["attempted_at"], "21")

    def test_secret_does_not_appear_in_public_failure(self):
        self.seed()
        with patch.object(scanner, "active_soccer_sports", return_value=([], {}, "Error offline-fixture")):
            data = self.publish()
        self.assertNotIn("offline-fixture", self.out.read_text(encoding="utf-8"))
        self.assertEqual(data["errors"], ["Error [masqué]"])


if __name__ == "__main__":
    unittest.main()
