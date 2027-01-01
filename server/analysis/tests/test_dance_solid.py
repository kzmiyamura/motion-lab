"""dance_solid（3D の腕が頭や胴を突き抜けないように直す）の確認。動画も骨格も使わない"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dance_solid as sd      # noqa: E402

N, HIP = 60, (1.0, .975)


def scene(wrist, elbow):
    """男が原点で手前を向き、女は 1.5m 横。男の左手首と肘だけを決め、残りの腕は体の前に下ろす"""
    x, z, yaw = np.tile([0.0, 1.5], (N, 1)), np.zeros((N, 2)), np.zeros((N, 2))
    S, W, E = np.zeros((N, 2, 2, 3)), np.zeros((N, 2, 2, 3)), np.zeros((N, 2, 2, 3))
    for p in (0, 1):
        for k, sg in ((0, 1), (1, -1)):
            S[:, p, k] = [x[0, p] + sg * .185, HIP[p] + .40, 0]
            E[:, p, k] = S[:, p, k] + [sg * .08, -.26, .05]
            W[:, p, k] = E[:, p, k] + [-sg * .05, -.02, .26]
    W[:, 0, 0], E[:, 0, 0] = wrist, elbow
    return x, z, yaw, S, W, E


class Solid(unittest.TestCase):
    def check(self, x, z, S, W, E):
        self.assertLess(sd.inside(x, z, HIP, S, W, E).max(), .02)
        self.assertLess(np.abs(np.linalg.norm(E - S, axis=-1) - sd.UPARM).max(), .002)
        self.assertLess(np.abs(np.linalg.norm(W - E, axis=-1) - sd.FOREARM).max(), .002)

    def test_hand_in_head_goes_over_it(self):
        # 上げた手が頭のてっぺんの中にある → 頭の上へ出る
        x, z, yaw, S, W, E = scene([.02, 1.66, .02], [.24, 1.55, .12])
        link = np.full((N, 2), -1)
        w, e = sd.solid(x, z, yaw, HIP, S, W, E, link)
        self.check(x, z, S, w, e)
        self.assertGreater(w[30, 0, 0, 1], 1.70)

    def test_upper_arm_through_own_chest(self):
        # 反対側へ回した上腕が自分の胸の中を通っている → 肘が前へよける。手はほとんど動かない
        x, z, yaw, S, W, E = scene([-.20, 1.30, .25], [-.05, 1.30, .02])
        w, e = sd.solid(x, z, yaw, HIP, S, W, E, np.full((N, 2), -1))
        self.check(x, z, S, w, e)
        self.assertGreater(e[30, 0, 0, 2], .15)
        self.assertLess(np.linalg.norm(w[30, 0, 0] - W[30, 0, 0]), .08)

    def test_free_arms_stay_and_held_hands_meet(self):
        # 刺さっていない腕は動かさない。つないだ手は 1 つの点のまま
        x, z, yaw, S, W, E = scene([.45, 1.45, .30], [.40, 1.36, .12])
        x[:, 1] = .9
        S[:, 1, :, 0] -= .6
        W[:, 1, :, 0] -= .6
        E[:, 1, :, 0] -= .6
        W[:, 1, 1], E[:, 1, 1] = [.45, 1.45, .30], [.62, 1.25, .14]
        link = np.full((N, 2), -1)
        link[:, 0] = 1                       # 男の左手 - 女の右手
        w, e = sd.solid(x, z, yaw, HIP, S, W, E, link)
        self.assertLess(np.abs(w[:, 0, 0] - w[:, 1, 1]).max(), .03)
        self.assertLess(np.abs(w[:, 0, 1] - W[:, 0, 1]).max(), .02)


if __name__ == "__main__":
    unittest.main()
