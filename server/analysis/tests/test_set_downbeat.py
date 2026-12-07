"""set_downbeat.py: --count=N と、beatGrid が無い無音の動画の summary.manualPhase"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from set_downbeat import apply  # noqa: E402


class SetDownbeatTest(unittest.TestCase):
    def test_silent_writes_manual_phase_from_count(self):
        meas = {"summary": {}}
        mp = apply(meas, 2.40, "コマで確認", count=6, beat_sec=0.3087)
        self.assertEqual(meas["summary"]["manualPhase"], mp)
        self.assertAlmostEqual(mp["sec"], 2.40 - 5 * 0.3087, places=3)
        self.assertEqual(mp["source"], "manual")
        self.assertEqual(mp["note"], "コマで確認")

    def test_silent_needs_beat_sec(self):
        with self.assertRaises(ValueError):
            apply({"summary": {}}, 2.4, count=6)

    def test_beat_grid_count_shifts_downbeat(self):
        meas = {"summary": {"beatGrid": {"firstBeatSec": 0.1, "beatIntervalSec": 0.5}, "events": []}}
        db = apply(meas, 3.0, count=3)
        self.assertAlmostEqual(db["sec"], 2.0, places=3)
        self.assertNotIn("manualPhase", meas["summary"])
