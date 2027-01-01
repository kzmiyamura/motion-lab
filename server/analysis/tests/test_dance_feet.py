"""dance_feet（3D の足を、動画の足首の動きから作る）と、カメラの傾きを消す dance_track.upright の確認。動画も骨格も使わない"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import dance_feet as df       # noqa: E402
import dance_track as dt      # noqa: E402

M, FLOOR, BEAT = 200.0, 2.4, .4
G = np.arange(0, 8, 1 / dt.FPS)
N = len(G)


def scene(move=None):
    """2 人とも手前を向き、両足をそろえて立っている 8 秒。move(xy) で [コマ][人][左, 右][横, 高さ（下が +）] を動かす"""
    x = np.tile([-.6, .6], (N, 1))
    xy = np.zeros((N, 2, 2, 2))
    for f, side in ((0, df.SIDE), (1, -df.SIDE)):                  # 手前を向いていれば、左足は画面の右
        xy[:, :, f] = np.stack([x + side, np.full((N, 2), FLOOR)], 2)
    if move:
        move(xy)
    P, w = np.zeros((N, 2, 17, 3)), np.zeros((N, 2, 17, 2))
    w[:, :, [dt.L_ANK, dt.R_ANK]], P[:, :, [dt.L_ANK, dt.R_ANK], 2] = xy * M, .9
    return {"_T": G, "_P": P, "_w": w, "pxPerM": M, "t": G, "mid": np.zeros(N), "floor": FLOOR,
            "x": x, "z": np.zeros((N, 2)), "yaw": np.zeros((N, 2))}


def swing(xy):
    """男が 2.0〜2.3 秒に、左足を 25cm 持ち上げて 35cm 外へ運ぶ"""
    u = np.clip((G - 2.0) / .3, 0, 1)
    xy[:, 0, 0, 0] += .35 * df.smoothstep(u)
    xy[:, 0, 0, 1] -= .25 * np.sin(np.pi * u)


def at(t):
    return int(round(t * dt.FPS))


class Feet(unittest.TestCase):
    def test_moving_foot_follows_the_video_and_the_other_stays(self):
        F = df.feet(scene(swing), 0.0, 8 * BEAT)
        self.assertAlmostEqual(F[at(1.5), 0, 0, 0], -.49, delta=.01)
        self.assertAlmostEqual(F[at(3.0), 0, 0, 0], -.14, delta=.01)
        self.assertGreater(F[at(2.0):at(2.3), 0, 0, 2].max(), .15)                      # 写真のとおり持ち上がる
        self.assertLess(np.ptp(F[:, 0, 1, 0]), .01)                                     # 踏んでいる足は動かない
        self.assertLess(np.abs(np.diff(F[at(.5):at(1.8), :, :, :2], axis=0)).max(), .001)
        self.assertLessEqual(F[..., 2].min(2).max(), df.SKIM + 1e-9)                    # どちらかの足は床にある

    def test_swapped_names_are_put_right(self):
        r, want = scene(swing), df.feet(scene(swing), 0.0, 8 * BEAT)
        for a, b in ((20, 45), (at(2.1), at(2.2)), (120, 121), (150, 190)):             # 骨格が左右を取り違えた区間
            for v in (r["_w"], r["_P"]):
                v[a:b, :, [dt.L_ANK, dt.R_ANK]] = v[a:b, :, [dt.R_ANK, dt.L_ANK]]
        self.assertLess(np.abs(df.feet(r, 0.0, 8 * BEAT)[..., 0] - want[..., 0]).max(), .05)

    def test_kicked_foot_is_not_pulled_onto_the_other(self):
        # 蹴り上げた足がぶれて、骨格が両方の足首を踏んでいる足に重ねた 0.1 秒
        r, want = scene(swing), df.feet(scene(swing), 0.0, 8 * BEAT)
        r["_w"][at(2.1):at(2.2), 0, dt.L_ANK] = r["_w"][at(2.1):at(2.2), 0, dt.R_ANK]
        F = df.feet(r, 0.0, 8 * BEAT)
        self.assertLess(np.ptp(F[:, 0, 1, 0]), .02)
        self.assertLess(np.abs(F[:, 0, 0, 0] - want[:, 0, 0, 0]).max(), .10)

    def test_hidden_feet_step_on_the_count(self):
        r = scene()
        r["_P"][..., 2] = 0
        F = df.feet(r, 0.0, 8 * BEAT)
        self.assertTrue(np.isfinite(F).all())
        for f in (0, 1):
            self.assertGreaterEqual(int((np.diff((F[:, 0, f, 2] > .005).astype(int)) == 1).sum()), 4)      # 歩いている
        self.assertLess(np.abs(F[:, :, :, 0] - r["x"][:, :, None]).max(), .2)           # 体の下

    def test_feet_stay_with_the_body_from_the_first_frame(self):
        # 動画の頭の 1.5 秒は、2 人とも足を止めずに横へ 1.2m 進む
        def walk(xy):
            xy[..., 0] += (1.2 * np.clip(G / 1.5, 0, 1) - 1.2)[:, None, None]
        r = scene(walk)
        r["x"] = r["x"] + (1.2 * np.clip(G / 1.5, 0, 1) - 1.2)[:, None]
        F = df.feet(r, 0.0, 8 * BEAT)
        self.assertLess(np.abs(F[..., 0] - r["x"][:, :, None]).max(), .25)

    def test_no_count(self):
        self.assertTrue(np.isfinite(df.feet(scene(swing))).all())

    def test_who_stands_on_which_foot(self):
        foot, sure = df.support(np.array([.2, .6, 1.2, 2.2]), 0.0, BEAT, True)          # 1.5, 2.5, 4, 6.5 拍目
        self.assertEqual(foot.tolist(), [0, 1, 0, 0])
        self.assertEqual((sure > 0).tolist(), [True, True, False, True])                # 3〜5 は当てにしない
        self.assertEqual(df.support(np.array([.2]), 0.0, BEAT, False)[0].tolist(), [1])

    def test_depth_follows_the_body(self):
        self.assertAlmostEqual(float(df.depth(df.SIDE, 0.0, 0)), 0, delta=.01)          # 手前を向いて横へ開いた足は体の真横
        self.assertAlmostEqual(float(df.depth(0.0, np.pi / 2, 0)), -df.SIDE, delta=.01)  # 右を向けば左足は奥
        self.assertAlmostEqual(float(df.depth(0.0, np.pi / 2, 1)), df.SIDE, delta=.01)


class Upright(unittest.TestCase):
    def test_camera_tilt_is_removed(self):
        x = np.array([-.5, .6])
        y = {dt.L_SHO: -1.4, dt.R_SHO: -1.4, dt.L_HIP: -.9, dt.R_HIP: -.9, dt.L_ANK: 0, dt.R_ANK: 0}
        P = np.zeros((N, 2, 17, 3))
        for p in (0, 1):
            for j, h in y.items():
                P[:, p, j] = [(x[p] + (.1 if j % 2 else -.1)) * M, h * M, .9]
        P[:, 1, dt.L_SHO, 0] += 60 * (np.sin(G * 9) > .8)                               # ときどき体が傾いても、カメラの傾きとは見なさない
        a = np.radians(6 + 2 * np.sin(G / 2))                                           # ゆっくり揺れるカメラ
        c, s = np.cos(a)[:, None, None], np.sin(a)[:, None, None]
        q = P[..., :2].copy()
        P[..., 0], P[..., 1] = c * q[..., 0] - s * q[..., 1], s * q[..., 0] + c * q[..., 1]
        W = np.tile(np.eye(3), (N, 1, 1))
        w = dt.world(P, dt.upright(G, P, W)) / M
        tip = w[:, 0, [dt.L_SHO, dt.R_SHO], 0].mean(1) - w[:, 0, [dt.L_ANK, dt.R_ANK], 0].mean(1)
        self.assertLess(np.abs(tip[30:-30]).max(), .03)                                 # 1.4m の体の傾きが 3cm（約 1 度）以内
        level = w[:, 0, [dt.L_ANK, dt.R_ANK], 1].mean(1) - w[:, 1, [dt.L_ANK, dt.R_ANK], 1].mean(1)
        self.assertLess(np.abs(level[30:-30]).max(), .03)                               # 2 人の床の高さもそろう

    def test_nobody_seen(self):
        W = np.tile(np.eye(3), (N, 1, 1))
        self.assertTrue((dt.upright(G, np.zeros((N, 2, 17, 3)), W) == W).all())


if __name__ == "__main__":
    unittest.main()
