"""「背中に手」と読めた手が、3D で相手の体の表面（背中側）に付くか"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import dance_score as ds     # noqa: E402

N = 60


class Touch(unittest.TestCase):
    def rest(self, gap, word="back"):
        """向かい合う 2 人（男は +z、女は -z を向く）。20〜40 コマ目だけ男の右手が女に触れている"""
        r = {"t": np.arange(N) / 30, "x": np.zeros((N, 2)), "z": np.tile([-gap / 2, gap / 2], (N, 1)), "yaw": np.tile([0, np.pi], (N, 1))}
        S = ds.shoulders(r)
        W = S + np.array([0, -.3, 0])
        E, link = S + np.array([0, -.2, 0]), np.full((N, 2), -1)
        touch = [[[None, word if 20 <= i < 40 else None], [None, None]] for i in range(N)]
        W0 = W.copy()
        ds.rest_hands(r, S, W, E, link, touch)
        return r, S, W, W0

    def test_hand_goes_behind_the_partner(self):
        r, S, W, W0 = self.rest(.40)
        w = W[30, 0, 1]
        self.assertGreater(w[2] - r["z"][30, 1], .05)                       # 女の正面は -z なので、+z が背中側
        self.assertAlmostEqual(np.hypot(w[0], w[2] - r["z"][30, 1]), .22, 2)
        self.assertLess(w[0], 0)                                            # 男の右手は、自分の右側から回す
        self.assertLess(np.linalg.norm(w - S[30, 0, 1]), ds.UPARM + ds.FOREARM)

    def test_other_hands_and_times_stay(self):
        r, S, W, W0 = self.rest(.40)
        self.assertLess(np.abs(W[[0, -1]] - W0[[0, -1]]).max(), .01)
        self.assertLess(np.abs(W[:, 1] - W0[:, 1]).max(), 1e-9)
        self.assertLess(np.abs(W[:, 0, 0] - W0[:, 0, 0]).max(), 1e-9)

    def test_too_far_for_the_back_stays_on_the_near_side(self):
        r, S, W, W0 = self.rest(.70)
        self.assertLess(W[30, 0, 1, 2], r["z"][30, 1])


if __name__ == "__main__":
    unittest.main()
