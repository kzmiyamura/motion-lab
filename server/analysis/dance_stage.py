#!/usr/bin/env python3
"""
3D の段（jobWorker の danceScore.ts から）。flow_stage.py の後に動く（out/foot.npz と summary.danceSegments / countEstimate を使う）。

  python dance_stage.py sheets <video> <measurements.json>   手元の大きな写真 out/hands/（handReader.ts が Claude に読ませる）
  python dance_stage.py score <measurements.json>            踊りの譜面 out/dance.json（手の読み取り out/hands/hands.json があれば使う）

カメラが切り替わる動画は、いちばん長い踊りの区間だけを 3D にする（切れ目をまたぐと立ち位置がつながらない）
"""
import json
import os
import sys
import warnings

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

NO_COUNT_PERIOD = 2.6          # カウントが分からない動画で写真を撮る間隔の元にする 8 カウントの長さ


def setting(meas):
    """(foot.npz, tracks.json, 踊りの区間, 1 の時刻, 8 カウントの長さ)"""
    from flow_stage import sheet_count
    with open(meas, encoding="utf-8") as f:
        s = json.load(f).get("summary") or {}
    segs = s.get("danceSegments") or []
    use = max(segs, key=lambda g: g[1] - g[0]) if segs else None
    one, period = sheet_count(s, s.get("countEstimate") or {"count1Sec": None, "period8Sec": None})
    return os.path.join(os.path.dirname(os.path.abspath(meas)), "foot.npz"), meas[:-len(".json")] + ".tracks.json", use, one, period


def sheets(video, meas):
    import make_hand_sheets as mh
    foot, tracks, use, one, period = setting(meas)
    r = mh.main(video, foot, tracks, os.path.join(os.path.dirname(foot), "hands"), one, period or NO_COUNT_PERIOD, use)
    print(f"hands: sheets={len(r)}", flush=True)


def checked_rows(out):
    """写真と突き合わせ済みのレポートの行 [(行, 終わり)]"""
    try:
        with open(os.path.join(out, "result.json"), encoding="utf-8") as f:
            rt = json.load(f).get("routine") or {}
    except (OSError, ValueError):
        return []
    mv = [m for m in rt.get("moves") or [] if isinstance(m.get("start"), (int, float))]
    if rt.get("checked") is not True or len(mv) < 2:
        return []
    ends = [m["start"] for m in mv[1:]] + [2 * mv[-1]["start"] - mv[-2]["start"]]
    return list(zip(mv, ends))


def pass_sides(out):
    """同じ行から、女性が通った側 [(から, まで, "left" / "right")]"""
    return [(m["start"], e, m["passSide"]) for m, e in checked_rows(out) if m.get("passSide") in ("left", "right")]


def told_turns(out):
    """同じ行から、回転 {0: [(から, まで, +1 左 / -1 右, 回転数)], 1: [...]}（0 = 男、1 = 女）。1 回転より小さいものは向き直りなので使わない"""
    rows, got = checked_rows(out), {0: [], 1: []}
    for m, end in rows:
        t, lead = m.get("turn") or {}, m.get("leaderTurn") or {}
        for p, q in ((1, t if t.get("by") in ("follower", "both") else {}), (0, lead or (t if t.get("by") in ("leader", "both") else {}))):
            if q.get("direction") in ("left", "right") and (q.get("rotations") or 0) >= 1:
                got[p].append((m["start"], end, 1 if q["direction"] == "left" else -1, float(q["rotations"])))
    return got


def score(meas):
    import dance_score as ds
    foot, tracks, use, one, period = setting(meas)
    out = os.path.dirname(foot)
    hands = os.path.join(out, "hands", "hands.json")
    hd = None
    if os.path.exists(hands):
        with open(hands, encoding="utf-8") as f:
            hd = json.load(f).get("hands") or None
    s, _ = ds.score(foot, tracks, one, period, use, hd, sides=pass_sides(out), told=told_turns(out))
    s["hands3d"] = "read" if hd else "measured"
    tmp = os.path.join(out, "dance.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, os.path.join(out, "dance.json"))
    print(f"dance: {s['from']}-{s['to']} steps={len(s['steps'])} hands={s['hands3d']}", flush=True)


if __name__ == "__main__":
    warnings.simplefilter("ignore")
    {"sheets": sheets, "score": score}[sys.argv[1]](*sys.argv[2:])
