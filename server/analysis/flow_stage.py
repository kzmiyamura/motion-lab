#!/usr/bin/env python3
"""
解析の「続けて見る」段（jobWorker から FLOW_SHEETS=1 のときだけ）。

1. foot_extract.py で細かい骨格を取る（out/foot.npz。あれば取り直さない。前に同じ動画で取ったものが --foot-cache にあれば写す）
2. scene で踊りの区間を決める（一時停止・編集の切れ目・頭に戻った後を外す）→ summary.danceSegments
3. dance_track で全コマを通した 2 人の動きを作る → summary.danceTurns / dancePath / dancePasses。
   読み取りの Claude に渡す「測った動きの記録」は out/flow/motion.md（motion_facts.record）
4. count_estimate で無音でも「1」を出す → summary.countEstimate（合格しなければ status="unknown"）。
   人が確かめた「1」（--counts の置き場）があればそちらを使い、音から決めた「1」と食い違えば音の方を直す（settle_count）
5. make_flow_sheets で、踊りの区間の頭から終わりまでの続き写真を out/flow/ に書く。「1」が分かれば 5〜4 の 8 カウントごとにそろえる

Usage: python flow_stage.py <video> <yolo_model> <measurements.json> [--foot=既にある foot.npz] [--foot-cache=<動画ごとの置き場.npz>]
       [--counts=<動画ごとの、人が確かめた「1」.json>]
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def taught(path):
    """人がその動画について教えてくれたこと（動画ごとに 1 つ。解析し直しても残る）。どれも省ける:
    sec・count・period8Sec = カウントの位置（confirmed_count）、facts = [{"t": 秒, "say": 文}]（t の無いものは動画全体のこと）、
    use = [[から, まで]] = 踊りとして読む区間（スローの解説などを外す）、by = だれが確かめたか"""
    if not path or not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def confirmed_count(est, c):
    """人が確かめた「1」{"sec": 時刻, "count": その時刻のカウント, "period8Sec": 8 カウントの秒}。
    足と技の答えが合っていれば、そちら（動画全体に当てたもの）のまま。数字が出せない・0.7 拍より違うなら、確かめた方を使う"""
    if not isinstance(c.get("sec"), (int, float)):
        return est
    per = est["period8Sec"] or c["period8Sec"]
    one = c["sec"] - (c.get("count", 1) - 1) / 8 * per
    if est["status"] == "ok" and abs(((est["count1Sec"] - one) / per + .5) % 1 - .5) * 8 <= .7:
        return dict(est, confirmedBy=c.get("by"))
    est = {k: v for k, v in est.items() if k != "parts"}
    per = c["period8Sec"]
    one = c["sec"] - (c.get("count", 1) - 1) / 8 * per
    lo = (est.get("use") or [0])[0]
    return dict(est, status="ok", count1Sec=round(one - ((one - lo) // per) * per, 2), period8Sec=per, confirmedBy=c.get("by"))


def settle_count(data, est, guess=None):
    """音の拍（beatGrid）がある動画: 拍の位置は音のまま、どれが「1」かを足と技で決めたものに合わせる。
    楽器の打点から決まった「1」が 1 拍以内で合っていれば、音のまま。1 周の長さが違えば、後から付けた別の曲なので音は使わない。
    足と技で決めきれなかった動画では、その一番ありそうな答え（guess）とも合わない音の「1」は信用しない（1 と 5 の取り違え・スロー再生）"""
    import beat_phase
    import normalize_routine as nr
    import set_downbeat
    s = data["summary"]
    beats, g, down = nr.grid_from_beats(s), s.get("beatGrid"), nr.downbeat_from_beats(s)
    sure = est.get("status") == "ok"
    a = est if sure else guess
    if not beats or not a or not est.get("use"):
        return
    per, mid = beats[0], sum(est["use"]) / 2
    one = a["count1Sec"] + round((mid - a["count1Sec"]) / a["period8Sec"]) * a["period8Sec"]      # 動画の真ん中に近い「1」
    same_song = abs(a["period8Sec"] / per - 1) <= .015
    near = same_song and down and abs(((one - down["sec"]) / per + .5) % 1 - .5) * 8 <= 1
    if not sure:
        if down and not near:
            down.update(confidence=.3, doubt="feet")
        return
    if not same_song:
        s["beatGridUnused"], s["beatGrid"], s["beatGridReason"] = g, None, "other-song"
        return
    if near and down.get("source") in nr.TRUSTED_DOWNBEAT_SOURCES:
        return
    half, first = per / 16, beats[2]
    db = set_downbeat.apply(data, first + round((one - first) / half) * half, "足と技から（count_estimate.py）")
    db.update(source="feet", confidence=.9, barConfidence=.9, phraseConfidence=.9,
              evidence={"feet": {k: est.get(k) for k in ("sigma", "sure", "confirmedBy")}})
    for e in s.get("events") or []:
        if isinstance(e.get("t"), (int, float)):
            e["count"] = round(beat_phase.count_of(e["t"], db["sec"], per / 8), 2)


def sheet_count(summary, est):
    """写真に書くカウント。行の格子（normalize_routine）と同じ優先順: 音で決まった 1 → 足と技の 1 → 無し"""
    import count_line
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
    return count_line.make(est)      # 途中で 4 拍足した動画は、区切りつきの「1」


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


def main(video, model, meas, foot=None, cache=None, counts=None):
    out = os.path.dirname(os.path.abspath(meas))
    tracks = meas[:-len(".json")] + ".tracks.json"
    foot = foot or os.path.join(out, "foot.npz")
    skeleton(video, model, foot, cache)
    import count_estimate
    import make_flow_sheets
    import motion_facts
    import normalize_routine as nr
    import scene
    told = taught(counts)
    segs = [tuple(g) for g in told.get("use") or scene.load(video, os.path.join(out, "scene.npz"))["segments"]]
    with open(meas, encoding="utf-8") as f:
        data = json.load(f)
    s = data.setdefault("summary", {})
    s["danceSegments"] = [[round(x, 2) for x in g] for g in segs]
    s["taught"] = told.get("facts") or []
    runs = []
    try:   # 全コマを通した 2 人の動き。誰がいつどちらへ回ったか（読み取りの向きを確かめる）と、立ち位置・向き（行の「始 → 終」を書く）
        import dance_track
        runs = [dance_track.track(foot, tracks, g) for g in segs or [None]]
        s["danceTurns"] = [q for r in runs for q in dance_track.turn_list(r)]
        s["dancePath"] = [dance_track.path_list(r) for r in runs]
        s["dancePasses"] = [q for r in runs for q in motion_facts.passes(r)]
    except Exception as e:
        print(f"dance turns failed: {e}", file=sys.stderr)
    main_seg = scene.main_segment({"segments": segs})
    beats = nr.grid_from_beats(s)
    try:
        est = count_estimate.estimate(foot, tracks, use=main_seg, run=runs[segs.index(main_seg)] if runs and main_seg else None,
                                      tempo=beats[0] if beats else None)
    except Exception as e:   # 手がかりが足りない動画。写真だけは作る
        print(f"count estimate failed: {e}", file=sys.stderr)
        est = {"status": "unknown", "count1Sec": None, "period8Sec": None, "use": list(main_seg or [0, 0])}
    print(f"count: {json.dumps(est, ensure_ascii=False)}", flush=True)
    guess = est.pop("_guess", None)
    est = confirmed_count(est, told)
    s["countEstimate"] = est
    settle_count(data, est, guess)
    one, period = sheet_count(s, est)
    tmp = meas + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, meas)
    sheets = make_flow_sheets.main(video, foot, tracks, os.path.join(out, "flow"), one, period, segs or None)
    if s.get("danceTurns") is not None and s.get("dancePasses") is not None:   # 読み取りの Claude に渡す「測った動きの記録」
        with open(os.path.join(out, "flow", "motion.md"), "w", encoding="utf-8") as f:
            f.write(motion_facts.record(s, one, period))
    print(f"flow: dance={s['danceSegments']} count={est['status']} 1={one} period={period} sheets={len(sheets)}", flush=True)


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = dict(x[2:].split("=", 1) for x in sys.argv[1:] if x.startswith("--"))
    main(*a[:3], foot=o.get("foot"), cache=o.get("foot-cache"), counts=o.get("counts"))
