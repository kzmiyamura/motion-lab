#!/usr/bin/env python3
"""
3D の腕が、頭や胴を突き抜けないように直す（dance_score.arms の最後に呼ぶ）。

写真から決めた肘と手首は 1 コマごとにはもっともらしくても、奥行きの読みとならしのせいで、上げた腕が頭の中を通ったり、
上腕が自分の胸の中を通ったりする。ターンのところで起きるので目立つ。
刺さった分だけ外へ押し出し → 押し出した量を時間でならす → 骨の長さとつないだ手を守る、を繰り返す。
手の位置はなるべく動かさない（肘が先によける）。

体の寸法は src/engine/rigDims.ts と同じ。S / W / E = [コマ][人][左右][xyz]
"""
import numpy as np

UPARM, FOREARM = .28, .27
HEAD_Y, HEAD_R, TORSO_R = .58, .115, .135
TORSO = (.08, .40)                     # 胴のカプセルの芯（腰からの高さ）
NECK = (.44, .50, .045)
HAND_R, FORE_R, UP_R = .052, .044, .052
GAP = .03                              # 空ける隙間 [m]（画面のリグは体の傾きと膝の曲げで頭と肩が 3cm ほどずれるので、その分も見込む）
REACH = (UPARM + FOREARM) * .985


def _unit(v, other):
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return np.where(n > 1e-4, v / np.maximum(n, 1e-4), other)


def _out(p, x, z, lo, hi, rad, side):
    """点 p が縦のカプセル（芯 = (x, lo〜hi, z)）に入っている分だけ外へ出す動き。芯のそばでは side の向きへ"""
    c = np.stack([x, np.clip(p[:, 1], lo, hi), z], 1)
    v = p - c
    d = np.linalg.norm(v, axis=1)
    n = _unit(v + side * .03, side)    # 芯の近くでは向きが決まらないので、少しだけ side へ寄せておく
    return n * np.maximum(0, rad - d)[:, None]


def elbow(S, W, E):
    """肩と手首を決めたまま、骨の長さに合う円の上で、いまの肘に一番近い点"""
    v = W - S
    d = np.clip(np.linalg.norm(v, axis=-1, keepdims=True), .03, UPARM + FOREARM - 1e-4)
    u = _unit(v, np.array([0, -1.0, 0]))
    a = (UPARM ** 2 - FOREARM ** 2 + d ** 2) / (2 * d)
    c, rho = S + u * a, np.sqrt(np.maximum(0, UPARM ** 2 - a ** 2))
    q = E - c
    q = q - (q * u).sum(-1, keepdims=True) * u
    return c + rho * _unit(q, np.array([0, -1.0, 0]))


def _blur(d, fps, sec=.07):
    n = max(1, int(round(3 * sec * fps)))
    k = np.exp(-.5 * (np.arange(-n, n + 1) / (sec * fps)) ** 2)
    k /= k.sum()
    flat = np.pad(d.reshape(len(d), -1), ((n, n), (0, 0)), mode="edge")
    return np.stack([np.convolve(flat[:, j], k, "valid") for j in range(flat.shape[1])], 1).reshape(d.shape)


def solid(x, z, yaw, hip, S, W, E, link, fps=30, rounds=40):
    """x, z, yaw = [コマ][人]、hip = (男, 女) の腰の高さ、link = [コマ][男の左右] → つないだ女の手（-1 = なし）。直した W, E を返す"""
    n = len(x)
    F = np.stack([np.sin(yaw), np.zeros_like(yaw), np.cos(yaw)], -1)                     # 正面
    L = np.stack([np.cos(yaw), np.zeros_like(yaw), -np.sin(yaw)], -1)                    # 本人の左
    up = np.broadcast_to(np.array([0, 1.0, 0]), (n, 3))
    W0, E0, W, E = W.copy(), E.copy(), W.copy(), E.copy()
    for it in range(rounds):
        for p in (0, 1):
            for k, sg in ((0, 1), (1, -1)):
                s = S[:, p, k]
                # [体の点の作り方 (肘, 手首の重み), 半径]。上腕の付け根は胴に埋まっているのが正しいので見ない
                for base, t, rad in (("up", .55, UP_R), ("up", .8, UP_R), ("fore", 0, FORE_R), ("fore", .35, FORE_R), ("fore", .7, FORE_R), ("fore", 1, HAND_R)):
                    pt = s + (E[:, p, k] - s) * t if base == "up" else E[:, p, k] + (W[:, p, k] - E[:, p, k]) * t
                    move = np.zeros((n, 3))
                    for o in (0, 1):
                        mine = o == p
                        side = _unit(F[:, o] + sg * .5 * L[:, o], F[:, o]) if mine else _unit(np.stack([x[:, p] - x[:, o], np.zeros(n), z[:, p] - z[:, o]], 1), F[:, o])
                        move += _out(pt, x[:, o], z[:, o], hip[o] + TORSO[0], hip[o] + TORSO[1], TORSO_R + rad + (0 if mine and base == "up" else GAP), side)
                        move += _out(pt, x[:, o], z[:, o], hip[o] + NECK[0], hip[o] + NECK[1], NECK[2] + rad + GAP, side)
                        # 頭: 上げた手は上へ、それ以外は横へよける
                        high = (pt[:, 1] > hip[o] + HEAD_Y + .02)[:, None]
                        move += _out(pt, x[:, o], z[:, o], hip[o] + HEAD_Y, hip[o] + HEAD_Y, HEAD_R + rad + GAP, np.where(high, up, side))
                    if base == "up":
                        E[:, p, k] += move / t * .8
                    else:
                        w = (1 - t) ** 2 + t ** 2
                        E[:, p, k] += move * (1 - t) / w * .8
                        W[:, p, k] += move * t / w * .8
        for a in (0, 1):                                                                  # つないだ手は同じ点
            i = np.where(link[:, a] >= 0)[0]
            mid = (W[i, 0, a] + W[i, 1, link[i, a]]) / 2
            W[i, 0, a], W[i, 1, link[i, a]] = mid, mid
        if it < rounds - 8:                                                               # 押し出した量を時間でならし、要らなくなった分は戻す
            W, E = W0 + _blur(W - W0, fps) * .97, E0 + _blur(E - E0, fps) * .97
        far = np.linalg.norm(W - S, axis=-1, keepdims=True)
        W = np.where(far > REACH, S + (W - S) * REACH / np.maximum(far, 1e-6), W)
        E = elbow(S, W, E)
    return W, E


def inside(x, z, hip, S, W, E):
    """確かめ用: [コマ][人][左右] の、頭（自分・相手）と胴への一番深い食い込み [m]"""
    out = np.zeros(W.shape[:3])
    for p in (0, 1):
        for k in (0, 1):
            s, e, w = S[:, p, k], E[:, p, k], W[:, p, k]
            pts = [(s + (e - s) * t, UP_R) for t in (.5, .7, .9)] + [(e + (w - e) * t, FORE_R) for t in (0, .25, .5, .75)] + [(w, HAND_R)]
            for q, rad in pts:
                for o in (0, 1):
                    for lo, hi, R in ((TORSO[0], TORSO[1], TORSO_R), (HEAD_Y, HEAD_Y, HEAD_R)):
                        c = np.stack([x[:, o], np.clip(q[:, 1], hip[o] + lo, hip[o] + hi), z[:, o]], 1)
                        out[:, p, k] = np.maximum(out[:, p, k], R + rad - np.linalg.norm(q - c, axis=1))
    return out
