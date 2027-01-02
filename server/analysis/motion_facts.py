#!/usr/bin/env python3
"""
全コマを通して追った 2 人の動き（dance_track.track）を、「いつ・だれが・どちらへ・何回転」「女性が男性のどちら側を通ったか」の
事実の並びに直す。技の中身はこれを土台にする:

- record … 読み取りの Claude に渡す「測った動きの記録」（flow_stage.py が out/flow/motion.md に書く）
- table  … 仕上げの Claude に渡す 1 枚の表。測った動き・手の読み取り・本文を 8 カウントごとに並べ、規則で見つけた食い違いを添える

写真を 1 枚ずつ見て当てるより確か。正解表の 5 本で、通過は 67 回中 61 回（手前か奥かは 56 回中 54 回）、回る向きは正解がはっきりしている
38 回が全部合った（食い違って見えた所は、0.1 秒刻みの大きい写真で見ると正解表の方が違っていた）。回転数はおおむね ±½。

向きは本人から見た左回り・右回り。通る側は、女性の方を向いた男性から見た左右（左 = CBL、右 = 逆CBL）。

- report … 仕上げた行からレポートの文（report.md）を書き直す

Usage: python motion_facts.py table <measurements.json> <result.json> <out.md>      （out/hands/hands.json と out/flow/index.json があれば使う）
       python motion_facts.py report <measurements.json> <result.json> <report.md>   （normalize_routine の後。report.md は上書き）
"""
import json
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_line as cl      # noqa: E402

FAR = .12            # 2 人の左右がこれより離れたら、どちら側にいるかが決まる [m]
MIN_TURN = .4        # これより小さい向き直りは書かない（回転）
TURN = .7            # これより小さければ「向きを変えただけ」でターンとは言わない
PASS_TURN = 1.15     # 通り抜けながらの向き直りは、ここまでは普通の CBL でも起きる（体の向き直り ½〜¾ + 測り過ぎ）
WHO = {"leader": "男性", "follower": "女性"}
SIDE = {"left": "左", "right": "右"}
COUNTS = (5, 6, 7, 8, 1, 2, 3, 4)
HAND = {"L": "左手", "R": "右手"}
PLACE = {"low": "腰より下", "waist": "腰", "chest": "胸", "shoulder": "肩", "face": "顔", "over": "頭の上", "mneck": "男性の首の後ろ",
         "wneck": "女性の首の後ろ", "mback": "男性の背中側", "wback": "女性の背中側", "neck": "首", "back": "背中", "arm": "腕"}
HOLD = {"none": "離れている", "double": "両手", "cross": "両手がクロス", "cross_R": "両手がクロス（男性の右手が上）", "cross_L": "両手がクロス（男性の左手が上）",
        "twist": "ねじれ", "closed": "組んだ形", "LR": "男性の左手と女性の右手", "RL": "男性の右手と女性の左手", "LL": "左手どうし", "RR": "右手どうし"}
PASSING = {"cbl", "cbl_inside_turn", "cbl_outside_turn", "reverse_cbl"}


def passes(r):
    """左右の入れ替わり [{t, from: 女性のいた画面の側, near: カメラの手前を通ったか, side: 男性のどちら側を通ったか, dz: 奥行きの差}]。r = dance_track.track"""
    import dance_track as dt
    t, dx, dz = r["t"], dt._smooth(r["x"][:, 1] - r["x"][:, 0], .06), r["z"][:, 1] - r["z"][:, 0]
    out, last = [], None
    for i in np.where(np.abs(dx) > FAR)[0]:
        if last is not None and np.sign(dx[i]) != np.sign(dx[last]):
            j = last + int(np.argmin(np.abs(dx[last:i + 1])))
            z = float(dz[(t >= t[j] - .12) & (t <= t[j] + .12)].mean())
            was = "left" if dx[last] < 0 else "right"
            out.append({"t": round(float(t[j]), 2), "from": was, "near": z > 0, "side": "left" if (was == "left") == (z > 0) else "right", "dz": round(z, 2)})
        last = i
    return out


def label(t, one, per):
    """写真の左上と同じ書き方（半拍きざみ）: カウント 2.4 → 「2&」"""
    one, per = cl.at(one, per, t)
    h = int(round((t - one) / per * 16)) % 16
    return f"{h // 2 + 1}{'&' if h % 2 else ''}"


def rotations(n):
    """回転数を読みやすく（¼ きざみ）: 0.74 → 「¾」、1.97 → 「2」"""
    q = max(1, int(round(abs(n) * 4)))
    return f"{q // 4 or ''}{['', '¼', '½', '¾'][q % 4]}"


def facts(summary):
    """回転（danceTurns）T1… と通過（dancePasses）P1… を、始まった順に 1 列にする"""
    ps = [dict(q, kind="pass", id=f"P{i}", t1=q["t"]) for i, q in enumerate(sorted(summary.get("dancePasses") or [], key=lambda q: q["t"]), 1)]
    ts = []
    for q in sorted(summary.get("danceTurns") or [], key=lambda q: q["t0"]):
        if abs(q["turns"]) < MIN_TURN:
            continue
        over = next((p["id"] for p in ps if q["t0"] - .2 <= p["t"] <= q["t1"] + .2), None)
        ts.append({"kind": "turn", "id": f"T{len(ts) + 1}", "t": q["t0"], "t1": q["t1"], "by": q["by"], "dir": "left" if q["turns"] > 0 else "right",
                   "n": abs(q["turns"]), "over": over})
    return sorted(ps + ts, key=lambda q: q["t"])


def is_turn(q):
    """ターンと呼べる回転か（通り抜けの向き直りや、体を開いただけの動きは違う）"""
    return q["kind"] == "turn" and q["n"] >= (PASS_TURN if q["over"] and q["by"] == "follower" else TURN)


def line(q, one=None, per=None):
    """事実 1 つを 1 行の文にする"""
    at = lambda t: f"{label(t, one, per)}（{t:.1f} 秒）" if one is not None and per else f"{t:.1f} 秒"      # noqa: E731
    if q["kind"] == "pass":
        go = "画面の左→右" if q["from"] == "left" else "画面の右→左"
        return f"{q['id']} {at(q['t'])}: 女性が男性の{SIDE[q['side']]}側を通る（{go}、カメラの{'手前' if q['near'] else '奥'}{'' if abs(q['dz']) >= .1 else '。手前か奥かは際どい'}）"
    d, n, when = SIDE[q["dir"]], rotations(q["n"]), f"{q['id']} {at(q['t'])}〜{at(q['t1'])}: {WHO[q['by']]}が"
    if q["over"] and q["by"] == "follower":
        return when + (f"通り抜けながら{d}回りに約{n}回転（通り抜けの向き直り ½ を含む）" if is_turn(q)
                       else f"通り抜けながら{d}へ約{n}（普通の CBL でもこのくらい向きが変わる。ターンと書くのは、上げた手の下で 1 回り見えたときだけ）")
    return when + (f"{d}回りに約{n}回転" if is_turn(q) else f"{d}へ約{n}だけ向きを変える（ターンではない）")


def bars(segments, one, per):
    """写真の 2 段（5-6-7-8 と 1-2-3-4）ごとの区間 [(1 の時刻, から, まで)]"""
    out = []
    if getattr(one, "parts", ()):
        return [r for a, b, o, p in cl.parts(one, per) for r in bars(cl.clip(segments, a, b), o, p)]
    for a, b in segments:
        k = int(np.floor((a - one) / per + .5))
        while one + (k - .5) * per < b:
            t = one + k * per
            if min(b, t + .5 * per) - max(a, t - .5 * per) > .25 * per:
                out.append((t, max(a, t - .5 * per), min(b, t + .5 * per)))
            k += 1
    return out


def owner(q, rows):
    """その動きのほとんどが入っている行（番号）。どの行にも入らなければ None"""
    lap = [min(q["t1"], b) - max(q["t"], a) for _, a, b in rows]
    k = int(np.argmax(lap)) if lap else -1
    return k if k >= 0 and lap[k] >= 0 else None


def place(paths, t):
    """t の、男性から見た女性の位置（画面の横、+ = 右）[m]。記録が無ければ None"""
    for p in paths or []:
        k = int(round((t - p["t0"]) / p["dt"]))
        if 0 <= k < len(p["leader"]["x"]):
            return p["follower"]["x"][k] - p["leader"]["x"][k]
    return None


def place_line(paths, row, per):
    got = [(c, place(paths, row[0] + (c - 1 if c < 5 else c - 9) * per / 8)) for c in COUNTS]
    return " / ".join(f"{c} {'右' if v > 0 else '左'}{abs(v):.2f}" for c, v in got if v is not None)


def usual_gap(paths):
    """2 人の横の間の、この動画のふつう [m]"""
    d = [abs(a - b) for p in paths or [] for a, b in zip(p["follower"]["x"], p["leader"]["x"])]
    return float(np.median(d)) if d else None


def moving(all_facts, rows, k, one, per):
    """k 行目の測った動きの箇条書き"""
    out = []
    for q in all_facts:
        o = owner(q, rows)
        if o == k:
            out.append(f"- {line(q, one, per)}{'（次の行まで続く）' if q['t1'] > rows[k][2] + .15 and k + 1 < len(rows) else ''}")
        elif o is not None and min(q["t1"], rows[k][2]) - max(q["t"], rows[k][1]) > .3:
            out.append(f"- （{'前' if o < k else '次'}の行の {q['id']} がかかっている）")
    return out or ["- 回転も通過も無い"]


TAUGHT = "**人が動画を見て確かめたこと（いちばん強い。測定や写真の読みと違っても、必ずこのとおりに書く）**"


def taught(summary, pick):
    """人が教えてくれたこと（flow_stage.taught の facts）のうち、時刻 t（動画全体のことなら None）が pick に合うものの行"""
    when = lambda t: "" if t is None else f"{t:.1f} 秒のあたり: "               # noqa: E731
    got = [f"- {when(q.get('t'))}{q['say']}" for q in summary.get("taught") or [] if pick(q.get("t"))]
    return [TAUGHT, "", *got, ""] if got else []


def record(summary, one=None, per=None):
    """読み取りの Claude に渡す「測った動きの記録」（Markdown の本文）"""
    fs, paths, segs = facts(summary), summary.get("dancePath"), summary.get("danceSegments") or []
    told = taught(summary, lambda t: True)
    if told:
        return "\n".join(told) + "\n" + record({**summary, "taught": []}, one, per)
    if one is None or not per or not segs:
        return "\n".join(f"- {line(q)}" for q in fs) + "\n"
    rows, usual, out = bars(segs, one, per), usual_gap(paths), []
    for k, row in enumerate(rows):
        out += ["", f"### 1 = {row[0]:.2f} 秒の行（{row[1]:.1f}〜{row[2]:.1f} 秒）", ""]
        where = place_line(paths, row, per)
        out += ([f"- 女性の位置（男性から見て画面の左右に何 m）: {where}"] if where else []) + moving(fs, rows, k, one, per)
    return (f"2 人の横の間は、この動画のふつうが {usual:.2f} m。\n" if usual else "") + "\n".join(out).lstrip("\n") + "\n"


# ---- 仕上げの表 ----

def hold_code(cell):
    """手の読み取り 1 コマ → 手の状態の欄の値（holdStart / holdEnd と同じ語彙）"""
    k = {x.split(":")[0] for x in cell.get("links") or []}
    if k == {"LR", "RL"}:
        return "double"
    if k == {"RR", "LL"}:
        return "cross"
    body = any(x.startswith("mR>") and x[3:] in ("back", "shoulder", "waist") for x in cell.get("touch") or [])
    if body and k <= {"LR"}:
        return "closed"
    return next(iter(k)) if len(k) == 1 else "none" if not k else "double"


def hand_runs(cells):
    """手の読み取りを、同じ状態が続く間ごとにまとめる [(から, まで, 文)]"""
    out = []
    for c in cells:
        links, touch = sorted(c.get("links") or []), sorted(c.get("touch") or [])
        key = (tuple(x.split(":")[0] for x in links), tuple(x.split(">")[0] for x in touch))
        if not out or out[-1]["key"] != key:
            out.append({"key": key, "t0": c["t"], "at": {x.split(":")[0]: [] for x in links}, "touch": touch})
        out[-1]["t1"] = c["t"]
        for x in links:
            out[-1]["at"][x.split(":")[0]].append(x.split(":")[1])
    rows = []
    for q in out:
        say = [f"{HOLD[k]}（{'→'.join(PLACE.get(v, v) for i, v in enumerate(at) if not i or at[i - 1] != v)}）" for k, at in q["at"].items()] or ["つないでいない"]
        say += [f"{'男性' if x[0] == 'm' else '女性'}の{HAND[x[1]]}が相手の{PLACE.get(x[3:], x[3:])}" for x in q["touch"]]
        rows.append((q["t0"], q["t1"], "、".join(say)))
    return rows


def same_hold(told, read):
    """本文の手の状態と、手の読み取りが同じか（読み取りはクロスの上下・ねじれまでは区別しない）"""
    if told.startswith("cross"):
        return read == "cross"
    if told == "twist":
        return read in ("double", "cross")
    return told == read or (told == "closed" and read in ("LR", "none"))      # 組んだ形の右手は背中に隠れて読めないことがある


def doubts(mv, k, rows, fs, cells, beat, gap, usual, nxt=None):
    """本文の 1 行と、測った動き・手の読み取りとの食い違い（規則で見つかるものだけ）"""
    out, (_, a, b) = [], rows[k]
    near = [q for q in fs if q["kind"] == "turn" and min(q["t1"], b + beat) - max(q["t"], a - beat) >= .3 * max(.1, q["t1"] - q["t"])]
    turn = mv.get("turn") or {}
    for by, told in (("follower", turn if turn.get("by") in ("follower", "both") else None),
                     ("leader", mv.get("leaderTurn") or (turn if turn.get("by") in ("leader", "both") else None))):
        mine, name = [q for q in near if q["by"] == by], WHO[by]
        if told and told.get("direction") in SIDE:
            n = told.get("rotations") or 1
            same = [q for q in mine if q["dir"] == told["direction"]]
            if not same and (mine or n >= 1):
                out.append(f"{name}の{SIDE[told['direction']]}回り{rotations(n)}回転が、測定に無い" + (f"（測定は {'、'.join(q['id'] for q in mine)}）" if mine else ""))
            elif same and min(abs(q["n"] - n) for q in same) >= .7:
                q = max(same, key=lambda q: q["n"])
                out.append(f"{name}の{SIDE[q['dir']]}回りは、本文が{rotations(n)}回転、測定（{q['id']}）が約{rotations(q['n'])}回転")
        elif not told:
            out += [f"{name}の{SIDE[q['dir']]}回り約{rotations(q['n'])}回転（{q['id']}）が、turn / leaderTurn の欄に無い"
                    for q in mine if is_turn(q) and owner(q, rows) == k]
    here = [q for q in fs if q["kind"] == "pass" and owner(q, rows) == k]
    if here and mv.get("passSide") in SIDE and all(q["side"] != mv["passSide"] for q in here):
        out.append(f"通る側が本文は男性の{SIDE[mv['passSide']]}側、測定（{here[0]['id']}）は{SIDE[here[0]['side']]}側")
    if here and mv.get("passSide") not in ("left", "right", "return"):
        out.append(f"女性が男性の{SIDE[here[0]['side']]}側を通っている（{here[0]['id']}）のに、passSide が空")
    if not here and mv.get("move") in PASSING:
        out.append("通り抜ける技なのに、この行に通過の記録が無い（前後の行とずれていないか）")
    if gap and usual and gap >= max(1.35 * usual, usual + .2) and mv.get("entryMove") != "open_break" and mv.get("holdStart") != "none":   # 手を離して踊る所は、離れていて当たり前
        out.append(f"6 のころに 2 人が {gap:.2f} m 離れている（ふつうは {usual:.2f} m）。オープンブレイクから入っていないか")
    for key, word, edge in (("holdStart", "始まり", a), ("holdEnd", "終わり", b)):
        got = [hold_code(c) for c in cells if abs(c["t"] - edge) <= 1.1 * beat and c.get("sure", 1) >= .6]
        if got and mv.get(key) and not any(same_hold(mv[key], g) for g in got):
            say = "」→「".join(HOLD[g] for i, g in enumerate(got) if not i or got[i - 1] != g)
            out.append(f"{word}の手が本文は「{HOLD.get(mv[key], mv[key])}」、手の読み取りは「{say}」")
    if nxt and mv.get("holdEnd") and nxt.get("holdStart") and mv["holdEnd"] != nxt["holdStart"]:
        out.append(f"終わりの手「{HOLD.get(mv['holdEnd'], mv['holdEnd'])}」と、次の行の始まりの手「{HOLD.get(nxt['holdStart'], nxt['holdStart'])}」がつながらない")
    return out


def raw_moves(result):
    """Claude が書いたままの行（normalize_routine が rawMoves に残す）"""
    r = (result or {}).get("routine") or {}
    return [m for m in r.get("rawMoves") or r.get("moves") or [] if isinstance(m, dict) and isinstance(m.get("start"), (int, float))]


def rows_of(summary, moves, one, per):
    """仕上げの表の行 [(1 の時刻, から, まで)]: カウントが分かれば 8 カウントごと、分からなければ本文の行ごと"""
    segs = summary.get("danceSegments") or []
    if one is not None and per and segs:
        return bars(segs, one, per)
    t = sorted(m["start"] for m in moves)
    return [(a, a, b) for a, b in zip(t, t[1:] + [max([b for _, b in segs] + [t[-1] + .5])])] if t else []


def table(summary, moves, hands=(), one=None, per=None, flow=None, close=None):
    """(Markdown, [{row, one, start: 本文の行の start（無ければ None）, doubts}])"""
    fs, paths, rows = facts(summary), summary.get("dancePath"), rows_of(summary, moves, one, per)
    counted = one is not None and bool(per)
    beat, usual, mine, left = (per or 2.6) / 8, usual_gap(paths), {}, list(moves)
    for k, row in enumerate(rows):
        got = [m for m in left if abs(m["start"] - row[0]) <= (.5 * per if counted else .01)]
        if got:
            mine[k] = min(got, key=lambda m: abs(m["start"] - row[0]))
            left.remove(mine[k])
    say = lambda t: label(t, one, per) if counted else f"{t:.1f} 秒"         # noqa: E731
    out, index = [f"2 人の横の間は、この動画のふつうが {usual:.2f} m。" if usual else "", "", *taught(summary, lambda t: t is None)], []
    for k, row in enumerate(rows):
        mv, (_, a, b) = mine.get(k), row
        cells = [c for c in hands if a - beat * 1.1 <= c["t"] <= b + beat * 1.1]
        pics = [s["file"] for s in (flow or {}).get("sheets") or [] if s["to"] > a + .1 and s["from"] < b - .1]
        pics += [s["file"] for s in (close or {}).get("sheets") or [] if s["cells"] and s["cells"][-1]["t"] > a and s["cells"][0]["t"] < b]
        out += ["", f"## 行 {k + 1}　" + (f"1 = {row[0]:.2f} 秒（5 が {a:.1f} 秒、4 の終わりが {b:.1f} 秒）" if counted else f"{a:.1f}〜{b:.1f} 秒"), ""]
        out += ([f"写真: {'、'.join(pics)}", ""] if pics else []) + taught(summary, lambda t: t is not None and a <= t < b) + ["**測った動き**", ""]
        where = place_line(paths, row, per) if counted else ""
        out += ([f"- 女性の位置（男性から見て画面の左右に何 m）: {where}"] if where else []) + moving(fs, rows, k, one, per)
        inside = [c for c in cells if a - .01 <= c["t"] < b + .01]
        if inside:
            out += ["", "**手の読み取り（拡大写真から別に読んだもの）**", ""]
            out += [f"- {say(t0)}{'' if t0 == t1 else '〜' + say(t1)}: {w}" for t0, t1, w in hand_runs(inside)]
        out += ["", "**本文（今の読み）**", ""]
        bad = []
        if mv:
            keep = {x: mv.get(x) for x in ("name", "move", "entryMove", "passSide", "holdStart", "holdEnd", "turn", "leaderTurn", "story", "confidence")}
            out += ["```json", json.dumps(keep, ensure_ascii=False), "```"]
            gap = max([abs(v) for v in (place(paths, row[0] + (c - 9) * beat) for c in (5.5, 6, 6.5)) if v is not None] or [0]) if counted else None
            bad = doubts(mv, k, rows, fs, cells, beat, gap, usual, mine.get(k + 1))
        else:
            out.append("- （この 8 カウントの行が無い。写真を見て作る）")
        if bad:
            out += ["", "**食い違い（規則で見つけたもの。写真で確かめて直す）**", ""] + [f"- {x}" for x in bad]
        index.append({"row": k + 1, "one": round(row[0], 2), "start": mv["start"] if mv else None, "doubts": bad})
    return "\n".join(out).strip() + "\n", index


def load(path):
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def materials(meas, result):
    """table() に渡す材料一式"""
    from flow_stage import sheet_count
    s, d = (load(meas) or {}).get("summary") or {}, os.path.dirname(os.path.abspath(meas))
    one, per = sheet_count(s, s.get("countEstimate") or {"count1Sec": None, "period8Sec": None})
    hands = (load(os.path.join(d, "hands", "hands.json")) or {}).get("hands") or []
    return s, raw_moves(result), hands, one, per, load(os.path.join(d, "flow", "index.json")), load(os.path.join(d, "hands", "index.json")) if hands else None


def main(meas, result, out):
    """仕上げの表 <out.md> と、行の索引 <out.json> を書く"""
    got = materials(meas, load(result))
    md, index = table(*got)
    with open(out, "w", encoding="utf-8") as f:
        f.write(md)
    with open(os.path.splitext(out)[0] + ".json", "w", encoding="utf-8") as f:
        json.dump({"one": got[3], "period": got[4], "facts": [{k: q[k] for k in ("id", "kind", "t", "t1")} for q in facts(got[0])], "rows": index}, f, ensure_ascii=False)
    print(f"table: rows={len(index)} doubts={sum(len(r['doubts']) for r in index)}", flush=True)


# ---- レポートの文 ----

SHORT = {"LR": "男左×女右", "RL": "男右×女左", "LL": "左手どうし", "RR": "右手どうし", "double": "両手", "cross": "両手クロス", "cross_R": "両手クロス（男の右手が上）",
         "cross_L": "両手クロス（男の左手が上）", "twist": "ねじれ", "closed": "組んだ形", "none": "離れている"}


def clock(t):
    return f"{int(t // 60)}:{t % 60:04.1f}"


def turn_words(mv):
    """表の「回転」の欄。2 人同時でも回数が違えば分けて書く。欄は 1 人 1 つなので、男性が続けて逆へも回る行は、技名からもう 1 つを足す"""
    t, lead = mv.get("turn") or {}, mv.get("leaderTurn") or {}
    t, lead = t if t.get("direction") in SIDE else {}, lead if lead.get("direction") in SIDE else {}
    many = lambda q: rotations(q.get("rotations") or 1)                     # noqa: E731
    apart = t.get("by") == "both" and lead and (lead["direction"], many(lead)) != (t["direction"], many(t))
    told = [({"leader": "男", "both": "2人"}.get(t.get("by"), "女") if not apart else "女", t)] if t else []
    told += [("男", lead)] if lead and (apart or t.get("by") not in ("leader", "both")) else []
    out = [[w, f"{SIDE[q['direction']]}回り{many(q)}"] for w, q in told]
    named = re.findall(r"男性の(ライト|レフト)ターン", mv.get("name") or "")
    if len(named) == 2 and named[0] != named[1] and out and out[-1][0] == "男":
        mine, other = out[-1][1], "右回り1" if lead.get("direction", t.get("direction")) == "left" else "左回り1"
        first = mine.startswith("右") == (named[0] == "ライト")
        out[-1][1] = f"{mine}→{other}" if first else f"{other}→{mine}"
    return "／".join(f"{w} {x}" for w, x in out) or "—"


def section(md, title):
    """本文のレポートの「### title」の節（見出しごと）。無ければ空"""
    lines = md.split("\n")
    a = next((i for i, x in enumerate(lines) if x.startswith("### ") and title in x), None)
    if a is None:
        return []
    b = next((i for i in range(a + 1, len(lines)) if lines[i].startswith(("## ", "### "))), len(lines))
    return ["", *"\n".join(lines[a:b]).strip().split("\n")]


def overview(rows):
    """長い動画（分けて読んだもの）の題と要約。読んだ人はどれも一部しか見ていないので、行から数えて作る"""
    kinds = {"cbl": "CBL", "cbl_inside_turn": "CBL＋インサイドターン", "cbl_outside_turn": "CBL＋アウトサイドターン", "reverse_cbl": "逆CBL", "right_turn": "女性のライトターン",
             "left_turn": "女性のレフトターン", "leader_turn": "男性のターン", "copa": "コパ", "wrap": "ラップ", "hammerlock": "ハンマーロック", "shadow": "シャドー", "dip": "ディップ", "shine": "シャイン"}
    n = {}
    for m in rows:
        if m.get("move") in kinds:
            n[kinds[m["move"]]] = n.get(kinds[m["move"]], 0) + 1
    top = sorted(n.items(), key=lambda x: -x[1])[:5]
    return f"ペアワーク（8 カウント × {len(rows)}）", ("多い技: " + "、".join(f"{k} {v} 回" for k, v in top)) if top else ""


def report_text(result, old):
    """仕上げた行（normalize_routine の後）から report.md を組み立てる。画面のシートと同じ行・同じ文なので食い違わない。
    リーダーの見分け方・根拠・動画のメモは、本文のレポート（old）のものを残す"""
    rows = [m for m in (result.get("routine") or {}).get("moves") or [] if isinstance(m, dict) and isinstance(m.get("start"), (int, float))]
    counted = (result["routine"].get("grid") or {}).get("provisional") is not True
    head = [x.strip() for x in old.split("\n## ")[0].split("\n")]
    title = result.get("title") or next((x[2:] for x in head if x.startswith("# ")), "解析レポート")
    lead = next((x for x in head if x.startswith("リーダー")), "")
    said = result.get("summaryText") or next((x for x in head if x and not x.startswith("#") and x != lead), "")
    if result.get("parts"):
        title, said = overview(rows)
    said = said + "。" if said and not said.endswith(("。", "！", "？")) else said
    # 「オープンブレイクからの逆CBL」。「組んで右回りに1周」のように動作で始まる名前は「〜から、組んで…」
    opened = lambda s: "オープンブレイクから" + ("、" if re.match(r"[^A-Za-zァ-ヶ→]*?(?:て|で|まま)", s) else "の") + s      # noqa: E731
    name = lambda m: (opened if m.get("entryMove") == "open_break" else str)(str(m.get("name") or ""))      # noqa: E731
    counts = lambda m: f"【{'5-8・1-4' if m.get('startCount', 5) == 5 else str(m['startCount']) + '-4'}】" if counted else ""         # noqa: E731
    out = [f"# {title}", "", said, *(["", lead] if lead else []), "", "## 振付シート", "",
           "1 行は「5-6-7-8 で入り、1-2-3-4 が本体」。時刻は行の頭。" if counted else "時刻は行の頭。", "", "| # | 時刻 | 技 | 手 | 回転 |", "|---|---|---|---|---|"]
    for k, m in enumerate(rows, 1):
        a, b = SHORT.get(m.get("holdStart"), "—"), SHORT.get(m.get("holdEnd"), "—")
        out.append(f"| {k} | {clock(m['start'])} | {name(m)} | {a if a == b else f'{a}→{b}'} | {turn_words(m)} |")
    out += ["", "## 詳細（根拠）", "", "### 技のタイムライン"]
    for m in rows:
        s = m.get("story") or {}
        say = [(w, str(s[k]).strip().rstrip("。")) for w, k in (("", "entry"), ("男性: ", "leader"), ("女性: ", "follower")) if s.get(k)]
        out += ["", f"**{clock(m['start'])}{counts(m)} {name(m)}**", "", "".join(f"{w}{x}。" for w, x in say)]
    return "\n".join(out + section(old, "根拠") + section(old, "特徴メモ")).rstrip() + "\n"


def report(meas, result, out):
    """仕上げの後の report.md を書き直し、まだ残っている食い違いを result.json（routine.factChecks）に残す"""
    r = load(result)
    _, index = table(*materials(meas, r))
    r["routine"]["factChecks"] = [{"row": x["row"], "one": x["one"], "doubts": x["doubts"]} for x in index if x["doubts"]]
    with open(out, encoding="utf-8") as f:
        text = report_text(r, f.read())
    for path, body in ((out, text), (result, json.dumps(r, ensure_ascii=False, indent=2))):
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            f.write(body)
        os.replace(path + ".tmp", path)
    print(f"report: rows={len(r['routine']['moves'])} 残った食い違い={json.dumps(r['routine']['factChecks'], ensure_ascii=False)}", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")      # cp932 だと「½」の print で落ち、書き終えたレポートが使われない
    {"table": main, "report": report}[sys.argv[1]](*sys.argv[2:])
