#!/usr/bin/env python3
"""
人が映像で確かめたカウント 1 の位置を measurements.json の summary.beatGrid.downbeat に書く（source = "manual"）。

beat_phase.py の自動の決め方（音の楽器の打点 + 踊りの手がかり）は、音の小節の位相に自信が無い動画で外れることがある
（ebc19e7f: 音は半拍 6 と 1 がほぼ同点で使われず、踊りの手がかり（CBL の通過 = 2 前後）だけで決めた位相が
男の踏む足と 4.5 拍ずれていた）。そういう動画は、男の踏む足（On2 は技によらず 1=左 2=右 3=左 5=右 6=左 7=右。
docs/salsa-knowledge/on2-timing-and-terms.md §1）をコマで見てカウント 1 を決め、ここで書き込む。
その後 normalize_routine.py → make_move_frames.py を回し直せば、振付シートとめくりのカウントが揃う
（normalize_routine は manual の downbeat を通過の位置で補正し直さない）。

書き換えるもの: summary.beatGrid.downbeat（元の downbeat は summary.beatGrid.downbeatPrev に 1 回目だけ残す）、
beatGrid.note、各イベントの count。格子（firstBeatSec・beatIntervalSec）は変えない。

--count=N: --sec が「カウント N」の時刻のとき（既定 1）。カウント 1 の時刻 = sec - (N-1)×拍。
beatGrid が無い無音の動画: summary.manualPhase = {sec: <カウント 1 の時刻>, beatSec, source: "manual", note, at} を書く
（拍は --beat-sec が必須）。normalize_routine.py が無音の格子の位相をこれに合わせる（周期・ドリフトは入れ替わりの当てはめのまま）。

Usage: python set_downbeat.py <measurements.json> --sec=<カウント N の時刻（秒）> [--count=N] [--beat-sec=<1 拍の秒>] [--note=<根拠>]
"""
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import beat_phase  # noqa: E402


def manual_downbeat(grid, sec, note="", prev=None):
    """beatGrid に書く downbeat（source = manual）。sec は 0 秒以降で最初のカウント 1 に畳む"""
    first, ib = float(grid["firstBeatSec"]), float(grid["beatIntervalSec"])
    sec = float(sec) % (8 * ib)
    half = (sec - first) / (ib / 2)
    out = {
        "sec": round(sec, 3),
        "source": "manual",
        "confidence": 1.0,
        "barConfidence": 1.0,
        "phraseConfidence": 1.0,
        "offsetHalfBeats": int(round(half)) % 16,
        "offbeatGrid": bool(int(round(half)) % 2),
        "evidence": {"manual": {"note": note, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}},
    }
    if isinstance(prev, dict):
        out["evidence"]["audio"] = (prev.get("evidence") or {}).get("audio")
    return out


def manual_phase(sec, count=1, beat_sec=None, note=""):
    """beatGrid が無い無音の動画に置くカウント 1 の時刻（summary.manualPhase）"""
    if not beat_sec or not math.isfinite(beat_sec) or beat_sec <= 0:
        raise ValueError("beatGrid が無い動画は --beat-sec（1 拍の秒）が必要です")
    return {
        "sec": round(float(sec) - (int(count) - 1) * float(beat_sec), 3),
        "beatSec": round(float(beat_sec), 4),
        "count": 1,
        "source": "manual",
        "note": note,
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def apply(meas, sec, note="", count=1, beat_sec=None):
    s = meas.setdefault("summary", {})
    g = s.get("beatGrid")
    if not g or not g.get("beatIntervalSec"):
        mp = manual_phase(sec, count, beat_sec, note)
        s["manualPhase"] = mp
        return mp
    sec = float(sec) - (int(count) - 1) * float(g["beatIntervalSec"])
    prev = g.get("downbeat")
    if prev is not None and (prev.get("source") != "manual") and "downbeatPrev" not in g:
        g["downbeatPrev"] = prev
    db = manual_downbeat(g, sec, note, prev)
    g["downbeat"] = db
    g["note"] = ("等間隔格子。downbeat.sec がカウント 1（On2 の 2 はその 1 拍後。source=manual は人が映像で確かめた位置）。"
                 "各イベントの count が合わせたカウント、count8 は位相未合わせの仮カウント")
    ib = float(g["beatIntervalSec"])
    for e in s.get("events") or []:
        if isinstance(e.get("t"), (int, float)) and math.isfinite(e["t"]):
            e["count"] = round(beat_phase.count_of(e["t"], db["sec"], ib), 2)
    return db


def main():
    pos = [a for a in sys.argv[1:] if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in sys.argv[1:] if a.startswith("--") and "=" in a)
    if len(pos) != 1 or "sec" not in opts:
        print(__doc__, file=sys.stderr)
        sys.exit(1)
    path = pos[0]
    with open(path, encoding="utf-8") as f:
        meas = json.load(f)
    db = apply(meas, float(opts["sec"]), opts.get("note", ""), int(opts.get("count", 1)),
               float(opts["beat-sec"]) if opts.get("beat-sec") else None)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meas, f)   # ASCII のまま（analyze_beats.py と同じ）
    os.replace(tmp, path)
    if "offsetHalfBeats" not in db:
        print(f"manualPhase set: count-1 sec={db['sec']} beatSec={db['beatSec']}", file=sys.stderr)
        return
    print(f"downbeat set: sec={db['sec']} offsetHalfBeats={db['offsetHalfBeats']} offbeatGrid={db['offbeatGrid']}",
          file=sys.stderr)


if __name__ == "__main__":
    main()
