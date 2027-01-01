"""すれ違う瞬間に骨格が 1 人分しか取れず、隠れ方の手がかりが逆を言っても、測った側（女性が手前）を通すか"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import dance_score as ds     # noqa: E402

T = np.arange(0, 2, 1 / 30)


class PassFront(unittest.TestCase):
    def track(self, dz):
        dx = np.interp(T, [0, .6, 1.4, 2], [-.6, -.6, .6, .6])      # 1.0 秒にすれ違う
        return {"t": T, "x": np.stack([0 * T, dx], 1), "z": np.stack([0 * T, 0 * T + dz], 1), "front": np.where(np.abs(dx) < .3, -1, 0)}

    def test_measured_side_wins_while_passing(self):
        f = ds.front_at_passes(self.track(.06))
        self.assertTrue((f[np.abs(T - 1) < .15] == 1).all())
        self.assertEqual(f[0], 0)

    def test_agreeing_cue_is_kept(self):
        r = self.track(-.06)
        np.testing.assert_array_equal(ds.front_at_passes(r), r["front"])

    def test_unsure_depth_follows_the_report(self):
        """画面の左から右へ: 手前なら男性の左側（CBL）、奥なら右側（逆CBL）"""
        for dz in (-.01, .06):
            for side, sign in (("left", 1), ("right", -1)):
                f = ds.front_at_passes(self.track(dz), [(0, 2, side)])
                self.assertTrue((f[np.abs(T - 1) < .15] == sign).all(), (dz, side))

    def test_clear_depth_beats_the_report(self):
        r = self.track(.3)
        r["front"][:] = 0
        np.testing.assert_array_equal(ds.front_at_passes(r, [(0, 2, "right")]), r["front"])
        r["front"][np.abs(T - 1) < .25] = 1
        np.testing.assert_array_equal(ds.front_at_passes(r, [(0, 2, "right")]), r["front"])

    def test_report_and_hiding_together_beat_the_depth(self):
        """男性の足が隠れて奥行きが逆に出た通過: 写真も隠れ方も「女性が手前」なら 2 対 1 でそちら"""
        r = self.track(-.3)
        r["front"] = -r["front"]
        f = ds.front_at_passes(r, [(0, 2, "left")])
        self.assertTrue((f[np.abs(T - 1) < .15] == 1).all())

    def test_rows_that_disagree_at_the_border_are_not_used(self):
        r = self.track(-.06)
        np.testing.assert_array_equal(ds.front_at_passes(r, [(0, 1.1, "right"), (1.1, 2, "left")]), r["front"])

    def test_standing_overlap_is_left_alone(self):
        r = self.track(.06)
        r["x"][:, 1] = -.1
        r["front"][:] = -1
        np.testing.assert_array_equal(ds.front_at_passes(r), r["front"])


if __name__ == "__main__":
    unittest.main()
