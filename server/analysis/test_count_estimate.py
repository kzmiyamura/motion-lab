#!/usr/bin/env python3
"""count_estimate と flow_stage の「1」の決め方の確認（作り物の手がかりで。動画は使わない）: python test_count_estimate.py"""
import json
import os
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_estimate as ce    # noqa: E402
import flow_stage              # noqa: E402

PER, ONE, LO, HI = 2.6, 1.0, 0.0, 26.0
M = ce.model()


def made(noise=2.0, per=PER, shift=lambda t: 0.0, only=None, seed=1):
    """count_model.json の形どおりに出る手がかり。shift(t) は時刻 t でカウントを何拍ずらすか"""
    rng = np.random.default_rng(seed)
    t = np.arange(LO, HI, 1 / 30)
    at = (((t - ONE) / per * 8 + np.array([shift(x) for x in t])) % 8 / 8 * ce.NB).astype(int) % ce.NB
    w = {k: (t, M[k][at] + rng.normal(0, noise, len(t))) for k in M if k not in ce.EVENTS}
    e = {}
    for k, n in (("pass", 7), ("start", 6), ("flip", 12), ("left", 40), ("right", 40)):
        p = M[k][at]
        e[k] = [(t[i], 1.0) for i in rng.choice(len(t), n, p=p / p.sum())]
    if only:
        e, w = {k: v for k, v in e.items() if k in only}, {k: v for k, v in w.items() if k in only}
    return e, w


def run(x, tempo=None):
    r = ce.solve(ce.loglik(*x, M, LO, HI), LO, HI - LO, tempo)
    return r, ce.passed(r)


def off(r):
    """動画の真ん中で、正解から何拍ずれているか"""
    mid = (LO + HI) / 2
    return ce.wrap((mid - r["one"]) / r["per"] * 8 - (mid - ONE) / PER * 8)


# そろった手がかり → 正しい「1」
r, ok = run(made())
assert ok and abs(off(r)) < .3 and abs(r["per"] - PER) < .02, r
# 音のテンポが分かっていれば使う。踊りと合わないテンポ（後から付けた別の曲）なら使わない
r, ok = run(made(), tempo=2.605)
assert ok and abs(off(r)) < .3, r
r, ok = run(made(), tempo=2.95)
assert ok and abs(off(r)) < .3 and abs(r["per"] - PER) < .02, r
# 途中で拍が 2 つずれる（映像の切れ目など）・雑音だけ → 数字を出さない
for x in (made(shift=lambda t: 2.0 * (t > HI / 2)), (made()[0].fromkeys(ce.EVENTS, []), {k: (t, np.random.default_rng(3).normal(0, 1, len(t))) for k, (t, _) in made()[1].items()})):
    r, ok = run(x)
    assert not ok, r
# 続けて見る手がかりを 3 秒ずつ並べ替えたもの（拍のつながりが無い）→ 数字を出さない
e, w = made()
n = 90
mix = np.concatenate([np.arange(i, min(i + n, len(w["step"][0]))) for i in np.random.default_rng(5).permutation(np.arange(0, len(w["step"][0]), n))])
r, ok = run(({}, {k: (t, y[mix]) for k, (t, y) in w.items()}))
assert not ok, r

# --- flow_stage: 人が確かめた「1」と、音から決めた「1」 ---
d = tempfile.mkdtemp()
p = os.path.join(d, "x.json")
none = {"status": "unknown", "count1Sec": None, "period8Sec": None, "use": [3.0, 20.0]}
good = {"status": "ok", "count1Sec": 3.6, "period8Sec": 2.6, "use": [3.0, 20.0]}
assert flow_stage.confirmed_count(none, flow_stage.taught(p)) is none                                # 確かめたものが無い
json.dump({"sec": 11.6, "count": 1, "period8Sec": 2.66, "by": "本人"}, open(p, "w", encoding="utf-8"))
x = flow_stage.confirmed_count(none, flow_stage.taught(p))
assert x["status"] == "ok" and abs(x["count1Sec"] - 3.62) < .01 and x["period8Sec"] == 2.66 and x["confirmedBy"] == "本人", x
assert flow_stage.confirmed_count(good, flow_stage.taught(p))["count1Sec"] == 3.6                     # 11.6 = 3.6 + 2.6 × 3.08（0.6 拍の差）→ 当てはめた方のまま
x = flow_stage.confirmed_count(dict(good, count1Sec=4.9), flow_stage.taught(p))                       # 半周ちがう → 確かめた方
assert abs(x["count1Sec"] - 3.62) < .01, x
json.dump({"sec": 2.87, "count": 6, "period8Sec": 2.444, "by": "本人"}, open(p, "w", encoding="utf-8"))
x = flow_stage.confirmed_count(dict(none, use=[0.0, 20.0]), flow_stage.taught(p))
assert abs(x["count1Sec"] - (2.87 - 5 / 8 * 2.444)) < .01, x


def audio(one, conf=.8, per=2.6):
    return {"summary": {"beatGrid": {"bpm": 480 / per, "firstBeatSec": .1, "beatIntervalSec": per / 8,
                                      "downbeat": {"sec": one, "source": "audio+dance", "confidence": conf}}, "events": [{"t": 3.6, "count": 5.0}]}}


a = audio(1.0)                                         # 3.6 = 1.0 + 2.6。音と足が合っている → 音のまま
flow_stage.settle_count(a, good)
assert a["summary"]["beatGrid"]["downbeat"]["source"] == "audio+dance"
assert flow_stage.sheet_count(a["summary"], good) == (1.0, 2.6)
a = audio(2.3)                                         # 半周ちがう → 足と技に合わせる（拍の位置は音の格子のまま）
flow_stage.settle_count(a, good)
b = a["summary"]["beatGrid"]
assert b["downbeat"]["source"] == "feet" and b["downbeatPrev"]["sec"] == 2.3, b
assert abs(ce.wrap((b["downbeat"]["sec"] - 1.0) / 2.6 * 8)) <= .25, b
assert abs((b["downbeat"]["sec"] - .1) / (2.6 / 16) % 1) < .01 or abs((b["downbeat"]["sec"] - .1) / (2.6 / 16) % 1) > .99, b
assert abs(a["summary"]["events"][0]["count"] - 1) < .3 or a["summary"]["events"][0]["count"] > 8.7, a
assert flow_stage.sheet_count(a["summary"], good)[0] == b["downbeat"]["sec"]
a = audio(1.0)                                         # 合っていても、楽器ではなく踊りの通過だけで決めた「1」なら、足と技の方にする
a["summary"]["beatGrid"]["downbeat"]["source"] = "dance"
flow_stage.settle_count(a, good)
assert a["summary"]["beatGrid"]["downbeat"]["source"] == "feet"
a = audio(2.3, conf=.2)                                # 音だけでは「1」が決まらなかった → 足と技で決める
flow_stage.settle_count(a, good)
assert a["summary"]["beatGrid"]["downbeat"]["source"] == "feet"
a = audio(1.0, per=2.8)                                # 1 周の長さが違う = 後から付けた別の曲 → 使わない
flow_stage.settle_count(a, good)
assert a["summary"]["beatGrid"] is None and a["summary"]["beatGridReason"] == "other-song" and a["summary"]["beatGridUnused"]
assert flow_stage.sheet_count(a["summary"], good) == (3.6, 2.6)
a = audio(2.3)                                         # 足と技で決めきれない → 一番ありそうな答えと音が合っていれば音のまま
flow_stage.settle_count(a, none, {"count1Sec": 2.5, "period8Sec": 2.61})
assert flow_stage.sheet_count(a["summary"], none) == (2.3, 2.6)
flow_stage.settle_count(a, none)
assert flow_stage.sheet_count(a["summary"], none) == (2.3, 2.6)
for g in ({"count1Sec": 1.0, "period8Sec": 2.6}, {"count1Sec": 2.3, "period8Sec": 2.9}):      # 合わない → 音の「1」も使わず、数字を出さない
    a = audio(2.3)
    flow_stage.settle_count(a, none, g)
    assert flow_stage.sheet_count(a["summary"], none) == (None, None) and a["summary"]["beatGrid"]["downbeat"]["doubt"] == "feet"
print("test_count_estimate: OK")
