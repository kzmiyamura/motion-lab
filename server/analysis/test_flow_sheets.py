#!/usr/bin/env python3
"""make_flow_sheets のコマ割りと flow_stage のカウントの選び方の確認（動画は使わない）: python test_flow_sheets.py"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flow_stage                     # noqa: E402
from flow_stage import sheet_count, skeleton    # noqa: E402
from make_flow_sheets import plan     # noqa: E402

# カウントあり: 5 から始まる 16 コマずつ。区間の外（一時停止・頭に戻った後）は空
cells, heads = plan([(0.46, 24.14)], 2.11, 2.6)
assert len(cells) % 16 == 0 and len(heads) == len(cells) // 16
shown = [(t, c) for t, c in cells if c]
assert min(t for t, _ in shown) >= .46 and max(t for t, _ in shown) < 24.14
one = next(t for t, c in shown if c.startswith("1 "))
assert abs(one - 2.11) < 1e-6 and cells[0][0] <= .46 < heads[1], heads
assert all(c.split()[0] == "5" for (t, c), h in zip(cells[16::16], heads[1:]) if c)
# 「1」が 0 秒でも、分からない扱いにしない
assert any(c and c.startswith("1 ") for _, c in plan([(0.0, 10.0)], 0.0, 2.6)[0])
# 区間が 2 つ: カウントは長い方だけ、短い方は秒だけ。間は空
cells, _ = plan([(0.0, 6.0), (8.0, 30.0)], 9.0, 2.6)
assert all(len(c.split()) == 1 for t, c in cells if c and t < 6) and all(len(c.split()) == 2 for t, c in cells if c and t > 8)
assert not any(c for t, c in cells if 6 <= t < 8)
# カウントなし: 区間の中を 0.1 秒ごと
cells, heads = plan([(1.0, 3.0), (5.0, 6.0)])
assert heads == [] and len(cells) == 30 and all(c for _, c in cells)

# 写真に書く 1: 足と技の 1。人が置いた 1 と近ければ位置は人、食い違えば書かない
est = {"count1Sec": 3.65, "period8Sec": 2.68}
assert sheet_count({}, est) == (3.65, 2.68)
assert sheet_count({"manualPhase": {"sec": 3.5}}, est) == (.82, 2.68)
assert sheet_count({"manualPhase": {"sec": 3.0}}, est) == (None, None)
assert sheet_count({}, {"count1Sec": None, "period8Sec": None}) == (None, None)
# 細かい骨格: 同じ動画の分が置き場にあれば写す。動画の方が新しければ使わず取り直し、置き場も新しくする
with tempfile.TemporaryDirectory() as d:
    video, cache, foot = (os.path.join(d, n) for n in ("v.mp4", "cache/v.npz", "foot.npz"))
    calls = []

    def fake(cmd, check):
        calls.append(cmd)
        open(cmd[4], "w").write("new")
    real, flow_stage.subprocess.run = flow_stage.subprocess.run, fake
    try:
        open(video, "w").write("v")
        skeleton(video, "m", foot, cache)
        assert len(calls) == 1 and open(cache).read() == "new"
        os.remove(foot)
        skeleton(video, "m", foot, cache)
        assert len(calls) == 1 and open(foot).read() == "new"
        os.remove(foot)
        os.utime(cache, (1, 1))
        skeleton(video, "m", foot, cache)
        assert len(calls) == 2
    finally:
        flow_stage.subprocess.run = real
print("test_flow_sheets: OK")
