#!/usr/bin/env python3
"""count_estimate の確認（作り物の手がかりで。動画は使わない）: python test_count_estimate.py"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_estimate as ce    # noqa: E402

PER, ONE, LO, HI = 2.6, 1.0, 0.0, 40.0


def made(foot_shift=0.0, foot_per=PER, jump=0.0):
    """1 と 5 を早く踏む男の足と、2 で通る女性。foot_shift は足だけをずらす拍数、jump は後半だけ全部をずらす拍数"""
    rng, e = np.random.default_rng(1), []
    for bar in range(-1, 16):
        def t(c, p=PER):
            return ONE + (bar + (c + (jump if bar >= 8 else 0) - 1) / 8) * p
        e.append((bar % 2, t(2) + rng.normal(0, .05), 1))
        for cs, k in ((ce.LEFT, 3), (ce.RIGHT, 4)):
            e += [(k, t(c + foot_shift, foot_per) + rng.normal(0, .03), 2) for c in cs]
    return np.array([x for x in e if LO <= x[1] < HI], float)


def run(e, apart_at=ce.APART_AT):
    g = np.arange(LO, HI, 1 / 30)
    y = .4 + .1 * np.cos(2 * np.pi * (((g - ONE) / PER * 8 + 1) - apart_at) / 8)
    m = {"use": (LO, HI), "sway": [], "apart": (g, y)}
    old, ce.evidence = ce.evidence, lambda *a, **k: (e.copy(), m)
    try:
        return ce.estimate(None, None)
    finally:
        ce.evidence = old


r = run(made())
assert r["status"] == "ok", r
assert abs((r["count1Sec"] - ONE) / PER * 8) < .4 and abs(r["period8Sec"] - PER) < .03, r
# 足だけ左右が逆・足だけ 1 周の長さが違う・途中で拍が 2 つずれる → 数字を出さない
for bad in (made(foot_shift=4), made(foot_per=2.3), made(jump=2)):
    r = run(bad)
    assert r["status"] == "unknown" and r["count1Sec"] is None and r["period8Sec"] is None, r
# 2 人がいちばん離れるのが 2（反対側）→ 数字を出さない
assert run(made(), apart_at=2.2)["status"] == "unknown"
# 足しか無い → 数字を出さない
e = made()
assert run(e[e[:, 0] > 2])["status"] == "unknown"
print("test_count_estimate: OK")
