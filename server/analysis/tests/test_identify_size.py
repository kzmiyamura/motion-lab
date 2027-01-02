"""相手の陰から出てきた人の代わりに、遠くの小さい人（ステージの演奏者・壁際の見物人）を追い続けないか（dance_track.identify）"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import dance_track as dt     # noqa: E402

T = np.arange(0, 4, 1 / 30)
BODY = np.array([[0, -1.5], [.05, -1.55], [-.05, -1.55], [.1, -1.5], [-.1, -1.5], [.3, -1], [-.3, -1], [.4, -.5], [-.4, -.5], [.4, 0], [-.4, 0],
                 [.2, 0], [-.2, 0], [.2, .9], [-.2, .9], [.2, 1.8], [-.2, 1.8]])


def body(x, y, torso, sure=.95):
    return np.concatenate([np.array([x, y]) + BODY * torso, np.full((17, 1), sure)], axis=1)


class Size(unittest.TestCase):
    def test_a_far_away_person_is_not_the_partner(self):
        """女性は 1.0〜1.4 秒に男性の陰を通り、左端に半分切れて出てくる（信頼度も低い）。右の奥には演奏者がずっと立っている"""
        K = np.full((len(T), 3, 17, 3), np.nan)
        for i, t in enumerate(T):
            K[i, 0] = body(400, 600, 200)                                          # 男性
            K[i, 1] = body(700, 300, 50, .98)                                      # 演奏者
            if t < 1.0:
                K[i, 2] = body(600 - 100 * t, 600, 180)
            elif t > 1.4:
                K[i, 2] = body(70, 600, 130, .6)
        z = {"t": T, "kps": K, "cam": np.repeat(np.eye(3)[None, :2], len(T), 0)}
        seen = T < 1.0
        tr = {0: (T, np.repeat([[400.0, 500.0]], len(T), 0), np.full(len(T), 200.0)),
              1: (T[seen], np.stack([600 - 100 * T[seen], np.full(seen.sum(), 500.0)], 1), np.full(seen.sum(), 180.0))}
        got = dt.identify(z, tr, 0)
        self.assertTrue((got[:, 0] == 0).all())
        self.assertFalse((got[:, 1] == 1).any())
        self.assertGreater((got[T > 1.5, 1] == 2).mean(), .9)


if __name__ == "__main__":
    unittest.main()
