#!/usr/bin/env python3
"""
解析の「続けて見る」段（jobWorker から FLOW_SHEETS=1 のときだけ）。

1. foot_extract.py で細かい骨格を取る（out/foot.npz。あれば取り直さない。前に同じ動画で取ったものが --foot-cache にあれば写す）
2. scene で踊りの区間を決める（一時停止・編集の切れ目・頭に戻った後を外す）→ summary.danceSegments
3. count_estimate で無音でも「1」を出す → summary.countEstimate（合格しなければ status="unknown"）
4. make_flow_sheets で、踊りの区間の頭から終わりまでの続き写真を out/flow/ に書く。「1」が分かれば 5〜4 の 8 カウントごとにそろえる

Usage: python flow_stage.py <video> <yolo_model> <measurements.json> [--foot=既にある foot.npz] [--foot-cache=<動画ごとの置き場.npz>]
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def sheet_count(summary, est):
    """写真に書くカウント。行の格子（normalize_routine）と同じ優先順: 音で決まった 1 → 足と技の 1 → 無し"""
    import normalize_routine as nr
    beats = nr.grid_from_beats(summary)
    down = nr.downbeat_from_beats(summary) if beats else None
    if down:
        return round(float(down["sec"]) % beats[0], 3), round(beats[0], 3)
    if beats:   # 音の拍はあるが 1 が決まらない動画は、行の格子も音の拍で作る。食い違う数字を写真に書かない
        return None, None
    one, period, man = est["count1Sec"], est["period8Sec"], (summary.get("manualPhase") or {}).get("sec")
    if one is not None and isinstance(man, (int, float)):   # 人が置いた 1 があれば位置はそちら（大きく食い違うなら数字を書かない）
        off = ((man - one) / period + 0.5) % 1 - 0.5
        return (round(man % period, 3), period) if abs(off) * 8 <= 0.7 else (None, None)
    return one, period


def skeleton(video, model, foot, cache=None):
    """細かい骨格を foot に用意する。同じ動画なら何度取っても同じなので、前に取ったもの（cache）があれば写すだけ（取り直すと数分〜十数分）。
    取り方（foot_extract.py）を変えたときは、置き場 storage/foot を空にする"""
    if os.path.exists(foot):
        return
    if cache and os.path.exists(cache) and os.path.getmtime(cache) >= os.path.getmtime(video):
        shutil.copyfile(cache, foot)
        return
    subprocess.run([sys.executable, os.path.join(HERE, "foot_extract.py"), video, model, foot, "--low-priority"], check=True)
    if cache:
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        shutil.copyfile(foot, cache + ".tmp")
        os.replace(cache + ".tmp", cache)


def main(video, model, meas, foot=None, cache=None):
    out = os.path.dirname(os.path.abspath(meas))
    tracks = meas[:-len(".json")] + ".tracks.json"
    foot = foot or os.path.join(out, "foot.npz")
    skeleton(video, model, foot, cache)
    import count_estimate
    import make_flow_sheets
    import scene
    sc = scene.load(video, os.path.join(out, "scene.npz"))
    segs = sc["segments"]
    try:
        est = count_estimate.estimate(foot, tracks, use=scene.main_segment(sc))
    except Exception as e:   # 手がかりが足りない動画。写真だけは作る
        print(f"count estimate failed: {e}", file=sys.stderr)
        est = {"status": "unknown", "count1Sec": None, "period8Sec": None}
    est = {k: v for k, v in est.items() if not k.startswith("_")}
    with open(meas, encoding="utf-8") as f:
        data = json.load(f)
    s = data.setdefault("summary", {})
    s["countEstimate"] = est
    s["danceSegments"] = [[round(x, 2) for x in g] for g in segs]
    try:   # 全コマを通した 2 人の動き。誰がいつどちらへ回ったか（読み取りの向きを確かめる）と、立ち位置・向き（行の「始 → 終」を書く）
        import dance_track
        runs = [dance_track.track(foot, tracks, g) for g in segs or [None]]
        s["danceTurns"] = [q for r in runs for q in dance_track.turn_list(r)]
        s["dancePath"] = [dance_track.path_list(r) for r in runs]
    except Exception as e:
        print(f"dance turns failed: {e}", file=sys.stderr)
    one, period = sheet_count(s, est)
    tmp = meas + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, meas)
    sheets = make_flow_sheets.main(video, foot, tracks, os.path.join(out, "flow"), one, period, segs or None)
    print(f"flow: dance={s['danceSegments']} count={est['status']} 1={one} period={period} sheets={len(sheets)}", flush=True)


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = dict(x[2:].split("=", 1) for x in sys.argv[1:] if x.startswith("--"))
    main(*a[:3], foot=o.get("foot"), cache=o.get("foot-cache"))
