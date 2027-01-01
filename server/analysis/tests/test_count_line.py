"""踊りの途中で 4 拍足した動画: 前と後ろを別々の「1」で数え、写真・行・足・3D が同じ線を使うか"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import count_estimate as ce      # noqa: E402
import count_line as cl          # noqa: E402
import dance_feet as df          # noqa: E402
import motion_facts as mf        # noqa: E402
import normalize_routine as nr   # noqa: E402
from make_flow_sheets import plan     # noqa: E402

HALF = {"status": "ok", "count1Sec": 1.0, "period8Sec": 2.4, "parts": [{"to": 8.18, "count1Sec": 1.0, "period8Sec": 2.4}, {"to": None, "count1Sec": 9.4, "period8Sec": 2.4}]}     # 9.4 は前の線の 5


class CountLine(unittest.TestCase):
    def test_plain_count_is_untouched(self):
        one, per = cl.make({"count1Sec": 1.0, "period8Sec": 2.4})
        self.assertEqual((type(one), cl.at(one, per, 99), cl.dump(one, per)), (float, (1.0, 2.4), None))
        self.assertEqual(cl.make({"count1Sec": None, "period8Sec": None}), (None, None))

    def test_labels_switch_at_the_cut(self):
        one, per = cl.make(HALF)
        self.assertEqual([mf.label(t, one, per) for t in (1.0, 7.0, 8.2, 9.4, 11.8)], ["1", "5", "5", "1", "1"])

    def test_rows_have_a_short_one_at_the_cut(self):
        one, per = cl.make(HALF)
        rows = mf.bars([(0, 14)], one, per)
        self.assertEqual([round(r[0], 1) for r in rows], [1.0, 3.4, 5.8, 8.2, 9.4, 11.8, 14.2])
        self.assertAlmostEqual(rows[3][2] - rows[3][1], 1.18, 2)                 # 足した 4 拍の行
        cells, heads = plan([(0, 14)], one, per)
        self.assertEqual(len(cells), 16 * len(heads))
        self.assertEqual([round(h, 1) for h in heads], [-.2, 2.2, 4.6, 7.0, 8.2, 10.6, 13.0])
        self.assertTrue(all(c[1] is None for c in cells[3 * 16 + 8:4 * 16]))      # 短い段の残りは空
        self.assertEqual(cells[4 * 16 + 8][1].split()[0], "1")

    def test_support_foot_follows_the_second_line(self):
        one, per = cl.make(HALF)
        t = np.array([1.15, 9.55])                                              # どちらも「1」を踏んでいる
        foot, _ = df.support(t, one, per / 8, True)
        self.assertEqual(list(foot), [0, 0])

    def test_checked_rows_take_the_heads_of_both_lines(self):
        starts = [1.0, 3.4, 5.8, 8.2, 9.4, 11.8]
        res = {"routine": {"timing": "on2", "checked": True, "moves": [{"start": t, "counts": 8, "name": f"技{i}", "move": "other"} for i, t in enumerate(starts)]}}
        got = nr.normalize(res, {"countEstimate": HALF, "danceSegments": [[0, 14]]}, 14.0)["routine"]["moves"]
        self.assertEqual([m["claudeStart"] for m in got], starts)
        self.assertEqual([round(m["start"], 1) for m in got], starts)

    def test_last_row_that_ends_before_its_one_is_kept(self):
        """最後の行が 5-6-7 で終わる動画（「1」は動画の外）。踊りの後に始まる行は捨てる"""
        est = {"status": "ok", "count1Sec": .4, "period8Sec": 2.8}
        mv = lambda ts: {"routine": {"timing": "on2", "checked": True, "moves": [{"start": t, "counts": 8, "name": f"技{i}", "move": "other"} for i, t in enumerate(ts)]}}   # noqa: E731
        for ts, n in (([.4, 3.2, 6.0, 8.8], 4), ([.4, 3.2, 6.0, 8.8, 11.6], 4)):
            got = nr.normalize(mv(ts), {"countEstimate": est, "danceSegments": [[.3, 8.6]]}, 20.0)["routine"]["moves"]
            self.assertEqual(len(got), n)

    def test_estimate_finds_four_added_beats_only(self):
        """手がかりを作り物にして、4 拍の足しは見つけ、2 拍のずれは認めない"""
        def like(shift):
            t = (np.arange(36 * ce.FPS) + .5) / ce.FPS
            b = ((t - 1) / 2.5 * 8 - np.where(t > 18, shift, 0)) % 8
            return 1.2 * np.cos((ce.BC[None] - b[:, None]) / 8 * 2 * np.pi)
        for shift, want in ((4, True), (2, False)):
            L = like(shift)
            got = ce.split(L, 0.0, ce.solve(L, 0.0, 36.0)["_beat"])
            self.assertEqual(got is not None, want, shift)
        two, cut = ce.split(like(4), 0.0, ce.solve(like(4), 0.0, 36.0)["_beat"])
        self.assertLess(abs(cut - 18), 1.3)


if __name__ == "__main__":
    unittest.main()
