"""Release verification and restoration tests using synthetic data only."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import release_integrity as release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "site"
        for name in release.PUBLIC_FILES:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('{"events":[]}' if name == "data/odds.json" else "test content", encoding="utf-8")
        self.manifest = release.create_manifest(self.root, "a" * 40, "123", "1")

    def test_roundtrip(self):
        self.assertEqual(release.verify_manifest(self.root), self.manifest)
        self.assertEqual(len(self.manifest["files"]), 5)

    def test_restore_separate_directory(self):
        restored = Path(self.temp.name) / "restored"
        shutil.copytree(self.root, restored)
        shutil.rmtree(self.root)
        self.assertEqual(release.verify_manifest(restored), self.manifest)

    def test_corrupted_javascript_rejected(self):
        (self.root / "app.js").write_text("corrupted", encoding="utf-8")
        with self.assertRaises(ValueError):
            release.verify_manifest(self.root)

    def test_corrupted_json_rejected(self):
        (self.root / "data/odds.json").write_text('{"events":[null]}', encoding="utf-8")
        with self.assertRaises(ValueError):
            release.verify_manifest(self.root)

    def test_missing_file_rejected(self):
        (self.root / "style.css").unlink()
        with self.assertRaises(ValueError):
            release.verify_manifest(self.root)

    def test_altered_manifest_metadata_rejected(self):
        altered = dict(self.manifest, event_count=999)
        (self.root / release.MANIFEST).write_text(json.dumps(altered), encoding="utf-8")
        with self.assertRaises(ValueError):
            release.verify_manifest(self.root)

    def test_invalid_json_constant_rejected(self):
        (self.root / "data/odds.json").write_text('{"events":[NaN]}', encoding="utf-8")
        with self.assertRaises(ValueError):
            release.create_manifest(self.root, "a" * 40, "123", "1")


if __name__ == "__main__":
    unittest.main()
