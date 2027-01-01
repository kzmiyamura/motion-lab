"""重なっている間、隠れて見えない人を後ろに置く（dance_track.in_front・dance_score.depth）の確認。動画も骨格も使わない"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dance_score as ds      # noqa: E402
import dance_track as dt      # noqa: E402

G = np.arange(0, 3, 1 / dt.FPS)
N = len(G)


def seen(man, woman, gap):
    """信頼度が man / woman の骨格と、2 人の横の間 gap [m] から、手前の人"""
    P = np.zeros((N, 2, 17, 3))
    P[:, 0, :, 2], P[:, 1, :, 2] = man, woman
    return dt.in_front(G, G, P, np.tile([0.0, gap], (N, 1)))


class Front(unittest.TestCase):
    def test_hidden_one_is_behind(self):
        self.assertTrue((seen(.3, .95, .1) == 1).all())
        self.assertTrue((seen(.95, np.nan, .1) == -1).all())           # 骨格が無い

    def test_unknown(self):
        self.assertTrue((seen(.9, .95, .1) == 0).all())                # 2 人とも見えている
        self.assertTrue((seen(.3, .95, .8) == 0).all())                # 横に離れていれば、隠れたのではない

    def depth(self, front):
        r = {"t": G, "x": np.tile([0.0, .05], (N, 1)), "z": np.tile([0.0, -.3], (N, 1)), "sureZ": np.tile([.1, .1], (N, 1)), "front": np.full(N, front)}
        ds.depth(r, np.zeros((N, 2, 2, 3)), np.zeros((N, 2, 2, 2)), np.zeros((N, 2, 2), bool), np.full((N, 2), -1), [[["", ""], ["", ""]]] * N)
        return r["z"][:, 1] - r["z"][:, 0]

    def test_depth_obeys(self):
        self.assertTrue((self.depth(1) > .1).all())                    # 測った奥行きが逆でも、女性が手前
        self.assertTrue((self.depth(0) < -.2).all())                   # 手がかりが無ければ、測ったまま


class Depth(unittest.TestCase):
    def foot(self, lift):
        """その場に立つ男。1.0〜1.6 秒だけ左足を lift [m] 持ち上げて止める"""
        P, w = np.zeros((N, 2, 17, 3)), np.zeros((N, 2, 17, 2))
        P[..., 2] = .9
        w[:, 0, dt.L_ANK] = np.stack([np.full(N, .1), 2.0 - lift * ((G > 1) & (G < 1.6))], 1) * 200
        w[:, 0, dt.R_ANK] = np.array([-.1, 2.0]) * 200
        return dt.foot_depth(G, G, P, w, 200.0, 0, 2.0)[0]

    def test_lifted_foot_is_not_far_away(self):
        self.assertLess(np.abs(self.foot(.4)).max(), .1)

    def test_walk_is_not_faster_than_a_person(self):
        z = np.where(G < 1.5, -.5, .5)                                 # 一瞬で 1m 動いた測り
        z[20:23] = 1.3                                                 # 一瞬だけ飛んだ値
        out = dt._walk(z, np.ones(N))
        self.assertLessEqual(np.abs(np.diff(out)).max() * dt.FPS, dt.WALK + .01)
        self.assertLess(np.abs(out[:35] + .5).max(), .05)
        self.assertLess(np.abs(out[-30:] - .5).max(), .05)


if __name__ == "__main__":
    unittest.main()
