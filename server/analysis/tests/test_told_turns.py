"""レポートにある回転が測定に無いとき、隠れている間の回り方を選び直すか（dance_track.retell）"""
import json
import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import dance_stage as st     # noqa: E402
import dance_track as dt     # noqa: E402

T = np.arange(0, 6, 1 / 30)
STEP = 2 * np.pi / dt.N_ANG


def setting(true, seen):
    """本当の向き true [rad] が、seen の間だけ見える手がかり"""
    ang = np.arange(dt.N_ANG) * STEP
    return np.where(seen[:, None], 6 * (1 - np.cos(ang[None] - true[:, None])), 0.0)


def turned(out):
    return (out[-1] - out[0]) / (2 * np.pi)


class Told(unittest.TestCase):
    def setUp(self):
        self.true = -2 * np.pi * np.clip((T - 2.5) / 1.0, 0, 1)                      # 2.5〜3.5 秒に右へ 1 回転
        self.E = setting(self.true, (T < 2.9) | (T > 3.3))                           # 後ろ半分は隠れている
        self.wrong = np.where(T < 3.0, self.true, -np.pi + np.pi * np.clip((T - 3.0) / .5, 0, 1))   # 半分回って、逆へ戻ったと測った

    def run_row(self, out, *row):
        out, miss = np.round(out / STEP) * STEP, np.zeros(len(T))
        dt.retell(T, self.E, out, miss, *row)
        return out

    def test_missing_turn_is_put_back(self):
        out = self.run_row(self.wrong.copy(), 1.5, 4.0, -1, 1.0)
        self.assertAlmostEqual(turned(out), -1, delta=.05)
        self.assertLess(np.abs(out - self.true)[(T < 2.4) | (T > 3.6)].max(), .2)

    def test_measured_turn_is_left_alone(self):
        was = np.round(self.true / STEP) * STEP
        np.testing.assert_array_equal(self.run_row(self.true.copy(), 1.5, 4.0, -1, 2.0), was)      # 向きが合っていれば、回数の違いでは触らない

    def test_a_step_back_in_the_middle_of_a_spin_is_a_lost_turn(self):
        """2.5 回転の途中の 0.3 秒が隠れて、少し戻ったと測った: 1 回転ぶん足す。回数が足りていれば触らない"""
        true = 2 * np.pi * 2.5 * np.clip((T - 1.5) / 1.5, 0, 1)
        self.E = setting(true, (T < 1.95) | (T > 2.3))
        k = (T >= 1.95) & (T <= 2.3)
        wrong = np.where(T > 2.3, true - 2 * np.pi, true)
        wrong[k] = np.interp(T[k], [1.95, 2.3], [true[T < 1.95][-1], true[T > 2.3][0] - 2 * np.pi])
        self.assertAlmostEqual(turned(self.run_row(wrong.copy(), 1.0, 3.5, 1, 2.5)), 2.5, delta=.05)
        self.assertAlmostEqual(turned(self.run_row(wrong.copy(), 1.0, 3.5, 1, 1.5)), 1.5, delta=.05)

    def test_a_reversed_stretch_beats_a_small_move_the_same_way(self):
        """すれ違いの向き直り（同じ向きに少し）と、逆に取った所の両方があれば、回転は逆に取った所にある"""
        out = np.interp(T, [0, 1.0, 1.5, 3.0, 3.4, 6], [0, 0, .35 * 2 * np.pi, .35 * 2 * np.pi, -.05 * 2 * np.pi, -.05 * 2 * np.pi])
        (a, b), = dt.moved(T, out, .5, 4.0, 1)
        self.assertTrue(2.9 < a < b < 3.5)
        (a, b), = dt.moved(T, out, .5, 2.5, 1)                                     # 逆の所が無ければ、同じ向きの所
        self.assertTrue(.9 < a < b < 1.6)

    def test_other_rows_keep_their_shape(self):
        was = np.round(self.wrong / STEP) * STEP
        out = self.run_row(self.wrong.copy(), 1.5, 4.0, -1, 1.0)
        for m in (T < 1.9, T > 4.1):
            np.testing.assert_allclose(np.diff(out[m]), np.diff(was[m]), atol=1e-9)

    def test_rows_to_turns(self):
        mv = [{"start": 1.0, "turn": {"by": "both", "direction": "left", "rotations": 2}, "leaderTurn": {"direction": "left", "rotations": 1}},
              {"start": 3.0, "turn": {"by": "follower", "direction": "right", "rotations": .5}}, {"start": 5.0}]
        with tempfile.TemporaryDirectory() as d:
            for checked, want in ((True, {0: [(1.0, 3.0, 1, 1.0)], 1: [(1.0, 3.0, 1, 2.0)]}), (False, {0: [], 1: []})):
                with open(os.path.join(d, "result.json"), "w", encoding="utf-8") as f:
                    json.dump({"routine": {"checked": checked, "moves": mv}}, f)
                self.assertEqual(st.told_turns(d), want)


if __name__ == "__main__":
    unittest.main()
