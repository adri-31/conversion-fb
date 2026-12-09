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
            self.assertEqual(result["events"], [event])
            self.assertEqual(json.loads(cache.read_text()), original)


if __name__ == "__main__":
    unittest.main()
