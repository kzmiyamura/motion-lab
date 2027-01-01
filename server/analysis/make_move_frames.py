#!/usr/bin/env python3
"""
振付シート用に、result.json の routine.moves の技1つにつき数コマ、主ペア（リーダー+フォロワー）を
大きく切り取った写真を作る。

アプリの「振付シート」は 1行 = 1技 で、文章の代わりにこの写真を見せる。スマホでは1コマずつ
横スクロールで大きく見せるので、コマは1枚ずつの画像にする（v2）。
技の区間は [start, 次の技の start]（routine は頭から隙間なく並ぶ前提）。次の技が無い・start が
前後しているときは counts × 拍間隔（routine.bpm → measurements の beatGrid → 既定値の順）で決める。

切り取り（crop_box）: tracks.json の主ペア（leaderPid とその相手。pid 0/1）の bbox を、各コマの前後
LOCAL_SEC 秒で合わせ、余白を足してから縦横比 CROP_ASPECT（2:3 の縦長）に広げる。画面収録の UI
（ステータスバー・Facebook のヘッダー・横のボタン）や後ろの観客が減り、2人がコマいっぱいに写る。
技の区間全体で合わせないのは、カメラが回り込む・寄る動画だと範囲が画面いっぱいになって切り取りが
効かないため。コマの前後でペアが取れないときは技の区間全体 → 動画全体のペアの範囲、tracks が
無ければフレーム全体を使う。はみ出す分（画面の端に寄っていて広げきれない）は黒で埋め、
全コマ同じ縦横比にそろえる。

コマの時刻（key_moments / pick_frames）: 等間隔ではなく、技の中の見どころを取る。0.6 秒おきの等間隔では
回転も「どこで通ったか」も写らない（ユーザー: 「写真から見て何が右ターンをどう2回かわからない」）:
  - 始まりと終わり（女性が画面の左右どちらにいるか）
  - 左右の入れ替わり（tracks.json の主ペアの腰の位置。normalize_routine が CV の CBL と重なるものだけ
    routine.moves[].sides.swapAt に残す）: 通過の瞬間と、抜けた後に2人とも写った最初のコマ
  - 回転（summary.events の Turn の spin.from〜to）: 回転中・回り始め・向き直り
  - 流れで読んだ行（story）は、どれも 3D の人形と同じ体の動き（summary.dancePath / danceTurns）から選ぶ（flow_moments）
  足りない分は一番広い隙間の真ん中で埋める。各コマに技の頭からの拍（routine.grid.beatSec）と短い説明を付ける
  （「2 男 右足」「5 通過」「7 右回り中」）。説明は画像に焼かず index.json に入れ、アプリが文字の大きさを決める

書き出し:
  <out_dir>/<NN>_<start>_<k>.jpg  1コマずつ（k = 0 始まり。左上に時刻）
  <out_dir>/<NN>_<start>.jpg      同じコマを横に並べた帯（v1 のフロント向け。キャッシュされた古いアプリ用）
  <out_dir>/<NN>_<start>_fKK.jpg  めくり（パラパラ漫画）用の密なコマ（半拍に 1 コマ＋見どころ。360x540・時刻なし）
  <out_dir>/index.json            {"version": 2, "complete": bool,
                                   "moves": [{"index", "start", "end", "url",
                                              "frames": [{"t", "url", "count", "label"}],
                                              "flip": [{"t", "url", "count", "label", "key"?, "half"?, "spin"?}]}]}
                                  index は routine.moves の 0 始まりの位置。url は帯。画像が作れなかった技は載せない。
                                  count は技の頭から数えた拍（1〜8）、label はそのコマの説明（空文字もある）。
                                  flip[] は frames[] とは別に足すだけ（frames[] は変えない）。key=true は見どころのコマ、
                                  half=true は拍の間（&）のコマ（count は直前の拍、label は「&」）。
                                  spin = [{by, dir, side}] はそのコマで回っている人（流れで読んだ行だけ。空 = だれも回っていない）
何度実行しても同じ結果になる（out_dir 内の古い jpg は消してから書く）。

Usage: python make_move_frames.py <video_path> <tracks.json> <result.json> <measurements.json> <out_dir> <url_prefix> [--only=2,5] [--no-flip]
  url_prefix: index.json に書く画像URLの前置き（例: /analysis-output/<jobId>/out/move_frames）
  --only: その番号（1 始まり）の技だけ作る（確かめ用。index.json にもその技だけ載る）
  --no-flip: めくり用の密なコマ（flip[]）を作らない（以前の出力と同じ）
"""
import glob
import json
import math
import os
import sys
import time

import cv2
import numpy as np

import pair_sides
from make_report_frames import fmt_time, grab

INDEX_VERSION = 2
DEFAULT_BEAT_SEC = 60 / 170   # サルサの標準的なテンポ（routineClip.ts の BASE_BPM と同じ）
MIN_SPAN_SEC = 1.0
MAX_SPAN_SEC = 12.0

CROP_ASPECT = 2 / 3           # 幅 / 高さ。立った2人が収まる縦長
TILE_W, TILE_H = 480, 720     # 1コマの出力サイズ（スマホで幅の半分強に出して 2〜3 倍密度）
STRIP_TILE_H = 360            # 帯（v1 互換）の高さ
JPEG_QUALITY = 80
MARGIN_X = 0.10               # bbox の幅に対する左右の余白
MARGIN_TOP = 0.12             # 頭上に上げた手が bbox からはみ出しやすいので上は広め（高さ比）
MARGIN_BOTTOM = 0.06          # 足元（画面収録の重ね文字で足首が切れることがある）
MIN_PAIR_FRAMES = 3           # 区間内でペアの枠がこれ未満なら動画全体の範囲を使う
LOCAL_SEC = 0.3               # 1コマの切り取りに使う前後の秒数（tracks は約 10fps）
MIN_LOCAL_FRAMES = 2          # コマの前後でペアの枠がこれ未満なら技の区間全体の範囲を使う


def pair_pids(tracks):
    """主ペアの pid（リーダー, フォロワー）。analyze_pair はペアに 0/1 を振り、leaderPid がリーダー"""
    lp = (tracks or {}).get("leaderPid")
    if lp in (0, 1):
        return lp, 1 - lp
    return 0, 1


def pair_bounds(frames, pids, t0=None, t1=None):
    """区間内（t0/t1 が None なら全体）の主ペアの bbox を合わせた範囲（正規化座標）と、使ったフレーム数。
    一瞬だけ誤検出された枠で広がりすぎないよう、端は外れ値を落とした値（5/95 パーセンタイル）"""
    xs1, ys1, xs2, ys2 = [], [], [], []
    n = 0
    for f in frames:
        t = f.get("t")
        if t0 is not None and not (t0 - 0.15 <= t <= t1 + 0.15):
            continue
        hit = False
        for p in f.get("kept", []):
            if p.get("pid") not in pids or not p.get("bbox"):
                continue
            x1, y1, x2, y2 = p["bbox"]
            xs1.append(x1); ys1.append(y1); xs2.append(x2); ys2.append(y2)
            hit = True
        n += hit
    if not xs1:
        return None, 0
    lo = lambda v: float(np.percentile(v, 5))
    hi = lambda v: float(np.percentile(v, 95))
    return (lo(xs1), lo(ys1), hi(xs2), hi(ys2)), n


def expand_to_aspect(box, frame_w, frame_h, aspect=CROP_ASPECT):
    """正規化 bbox に余白を足し、ピクセルで幅/高さ = aspect になるよう短い方を広げる。
    画面からはみ出す分は内側へずらし、それでも収まらなければ画面の端で切る（足りない分は描画時に黒で埋める）。
    返り値はピクセル座標 (x1, y1, x2, y2)"""
    x1, y1, x2, y2 = box
    bw, bh = (x2 - x1) * frame_w, (y2 - y1) * frame_h
    x1 = x1 * frame_w - bw * MARGIN_X
    x2 = x2 * frame_w + bw * MARGIN_X
    y1 = y1 * frame_h - bh * MARGIN_TOP
    y2 = y2 * frame_h + bh * MARGIN_BOTTOM
    w, h = x2 - x1, y2 - y1
    if w / h < aspect:
        w = h * aspect
    else:
        h = w / aspect
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2

    def place(c, size, limit):
        size = min(size, limit)
        a = min(max(c - size / 2, 0.0), limit - size)
        return a, a + size

    nx1, nx2 = place(cx, w, frame_w)
    ny1, ny2 = place(cy, h, frame_h)
    return int(round(nx1)), int(round(ny1)), int(round(nx2)), int(round(ny2))


def crop_box(frames, pids, t0, t1, global_box, frame_w, frame_h, t=None):
    """1コマの切り取り範囲（ピクセル）。
    t があればそのコマの前後 LOCAL_SEC のペアの範囲（カメラが回り込む・寄る動画では技の区間全体を
    合わせると画面いっぱいになって切り取りが効かないため）。足りなければ技の区間全体、
    それも足りなければ動画全体の範囲、それも無ければ None（フレーム全体）"""
    box = None
    if t is not None:
        box, n = pair_bounds(frames, pids, t - LOCAL_SEC, t + LOCAL_SEC)
        if n < MIN_LOCAL_FRAMES:
            box = None
    if box is None:
        box, n = pair_bounds(frames, pids, t0, t1)
        if n < MIN_PAIR_FRAMES:
            box = None
    if box is None:
        box = global_box
    if box is None:
        return None
    return expand_to_aspect(box, frame_w, frame_h)


def render_tile(frame, crop, t):
    """1コマ: 切り取って TILE_W x TILE_H に収め（はみ出し分は黒）、左上に時刻を入れる（t が None なら入れない）。
    crop が None（ペア不明）ならフレーム全体を縦横比そのまま高さ TILE_H に"""
    if crop is not None and (crop[2] - crop[0] < 10 or crop[3] - crop[1] < 10):
        crop = None
    if crop is not None:
        x1, y1, x2, y2 = crop
        sub = frame[y1:y2, x1:x2]
        sh, sw = sub.shape[:2]
        scale = min(TILE_W / sw, TILE_H / sh)
        nw, nh = max(1, int(round(sw * scale))), max(1, int(round(sh * scale)))
        tile = np.zeros((TILE_H, TILE_W, 3), np.uint8)
        ox, oy = (TILE_W - nw) // 2, (TILE_H - nh) // 2
        tile[oy:oy + nh, ox:ox + nw] = cv2.resize(sub, (nw, nh), interpolation=cv2.INTER_AREA)
    else:
        fh, fw = frame.shape[:2]
        nw = max(1, min(TILE_H * 2, int(round(fw * TILE_H / fh))))
        tile = cv2.resize(frame, (nw, TILE_H), interpolation=cv2.INTER_AREA)
    if t is None:
        return tile
    label = fmt_time(t)
    cv2.rectangle(tile, (0, 0), (16 + 20 * len(label), 44), (0, 0, 0), -1)
    cv2.putText(tile, label, (8, 33), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 235, 255), 2, cv2.LINE_AA)
    return tile


def strip_of(tiles):
    """コマを横に並べた帯（v1 のフロント向け）"""
    gap = np.full((STRIP_TILE_H, 4, 3), 255, np.uint8)
    row = []
    for tile in tiles:
        h, w = tile.shape[:2]
        small = cv2.resize(tile, (max(1, int(round(w * STRIP_TILE_H / h))), STRIP_TILE_H), interpolation=cv2.INTER_AREA)
        row += ([gap] if row else []) + [small]
    return np.hstack(row)


def beat_interval(routine, summary):
    """1拍の秒数。routine.bpm → beatGrid.beatIntervalSec → beatGrid.bpm → 既定値"""
    bpm = (routine or {}).get("bpm")
    if isinstance(bpm, (int, float)) and 40 <= bpm <= 260:
        return 60.0 / bpm
    grid = (summary or {}).get("beatGrid") or {}
    sec = grid.get("beatIntervalSec")
    if isinstance(sec, (int, float)) and 0.15 <= sec <= 1.5:
        return float(sec)
    gbpm = grid.get("bpm")
    if isinstance(gbpm, (int, float)) and 40 <= gbpm <= 260:
        return 60.0 / gbpm
    return DEFAULT_BEAT_SEC


def move_windows(moves, beat_sec, duration=None):
    """各技の (開始秒, 終了秒)。start が無い・動画の外の技は None"""
    out = []
    for k, mv in enumerate(moves):
        t0 = mv.get("start")
        if not isinstance(t0, (int, float)) or t0 < 0 or (duration is not None and t0 >= duration):
            out.append(None)
            continue
        counts = mv.get("counts")
        if not isinstance(counts, (int, float)) or counts <= 0:
            counts = 8
        nxt = None
        for later in moves[k + 1:]:
            s = later.get("start")
            if isinstance(s, (int, float)) and s > t0 and (duration is None or s < duration):
                nxt = s
                break
        t1 = nxt if nxt is not None else t0 + counts * beat_sec
        t1 = min(max(t1, t0 + MIN_SPAN_SEC), t0 + MAX_SPAN_SEC)
        if duration is not None:
            t1 = min(t1, duration)
        out.append((float(t0), float(t1)))
    return out


def frame_times(t0, t1, counts):
    """技の区間から取るコマの時刻（等間隔）。8カウントまでは5コマ、それより長い技は6コマ。
    最後のコマは次の技の頭と重ならないよう少し手前にする"""
    n = frame_count(counts)
    end = max(t0, t1 - 0.05)
    return [t0 + (end - t0) * k / (n - 1) for k in range(n)]


def frame_count(counts):
    return 5 if (counts or 8) <= 8 else 6


SIDE_JA = {"left": "左", "right": "右"}
DIR_JA = {"right": "右回り", "left": "左回り"}
MIN_KEY_GAP = 0.25      # 秒。選んだコマどうしがこれより近ければ後の方は取らない
AFTER_PASS_SEC = 0.5    # 通過の後、新しい側で2人とも写った最初のコマをこの秒数以降から探す
TURN_MIN_OVERLAP = 0.3  # 回転の区間が技の区間とこれ以上重なれば、その技の回転として扱う

# 間を埋めるコマの説明（On2。docs/salsa-knowledge/on2-timing-and-terms.md §1「踏む足」・ユーザー確認済み）
# 技によらず不変なのは「どの拍にどちらの足を踏むか」だけ（男 1=左 2=右 3=左 5=右 6=左 7=右、4・8 は踏まない）。
# 前／後ろは技しだいなので、一律には書かない。ベーシックの行だけ前後を足す（2 で右足を後ろ・6 で左足を前）。
# 通過・着地・回転は見えたコマ（key_moments）にだけ書く
FILL_LABEL = {1: "男 左足", 2: "男 右足", 3: "男 左足", 5: "男 右足", 6: "男 左足", 7: "男 右足"}
BASIC_FILL_LABEL = {**FILL_LABEL, 2: "男 右足を後ろ", 6: "男 左足を前"}
BASIC_MOVES = {"basic"}


def fill_label(mv, count):
    """拍のコマの説明（男の踏む足）。ベーシックの行だけ前後を付ける"""
    return (BASIC_FILL_LABEL if mv.get("move") in BASIC_MOVES else FILL_LABEL).get(count, "")


def start_count_of(mv):
    """行の頭のカウント（routine.moves[].startCount。5 から始まる行は 5。無ければ 1 = 従来の 1-8）"""
    sc = mv.get("startCount") if isinstance(mv, dict) else None
    return int(sc) if isinstance(sc, (int, float)) and 1 <= sc <= 8 else 1


def count_of(t, t0, beat, counts, start_count=1):
    """技の頭（start_count。既定はカウント 1）からの t の拍（1〜8、最寄りの拍）"""
    if not beat:
        return None
    k = int(math.floor((t - t0) / beat + 0.5))
    k = min(max(k, 0), max(1, int(counts or 8)) - 1)
    return (k + start_count - 1) % 8 + 1


def key_moments(mv, t0, t1, series, crosses, events):
    """技の区間の中の見どころの時刻 [(t, label, 優先度)]（優先度は小さいほど先に取る）。
    - 始まり・終わり（女性が画面の左右どちらにいるか付き）
    - 左右の入れ替わり: 通過の瞬間（隠れていた区間の中点）と、抜けた後に2人とも写った最初のコマ
    - 回転: 回り始め・回転中・向き直り（analyze_pair が全フレームで数えた spin.from〜to）"""
    end = max(t0, t1 - 0.05)
    sides = mv.get("sides") or {}
    out = []
    swap_at = sides.get("swapAt") or []
    # normalize_routine が CV の入れ替わりと重なるものだけ swapAt に残している（密着中の腰の重なりは除く）
    passes = [c for c in crosses if t0 <= c["t"] < t1
              and not ("sides" in mv and not any(abs(c["t"] - s) <= 0.05 for s in swap_at))]
    # 始まり・終わりの側: 区間の中で入れ替わったなら、最初の通過の前の側と最後の通過の後の側（写真と合う）。
    # sides.followerEnd は 6½ 拍目から読むので、それより後で戻った（1 つの 8 カウントで行って戻る）ときに食い違う
    s0 = SIDE_JA.get(passes[0]["from"] if passes else sides.get("followerStart"))
    s1 = SIDE_JA.get(passes[-1]["to"] if passes else sides.get("followerEnd"))
    out.append((t0, f"スタート（女は{s0}）" if s0 else "スタート", 0))
    for k, c in enumerate(passes):
        # 1 つの技に通過は 1 回。行って戻る入れ替わり（最初の通過の逆向き）は「戻る」と書く
        # （581ef6a2 のカード 1: 0:00 のクローズドで回りながら 0.74 秒に右へ、2.08 秒に左へ戻り、両方「通過」だった）
        back = k > 0 and c["from"] != passes[0]["from"]
        out.append((c["t"], f"女が{SIDE_JA[c['to']]}へ戻る" if back else "通過", 1))
        nxt = passes[k + 1]["t"] if k + 1 < len(passes) else end
        after = next((t for t, s in series if t >= c["t"] + AFTER_PASS_SEC and s == c["to"]), None)
        if after is not None and after < min(end, nxt) and not back:
            out.append((after, f"女が{SIDE_JA[c['to']]}へ抜けた", 4))
    turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else {}
    who = "leader" if mv.get("move") == "leader_turn" or turn.get("by") == "leader" else "follower"
    d = DIR_JA.get(turn.get("direction"))
    for e in events:
        if e.get("type") != "Turn" or e.get("by") != who:
            continue
        sp = e.get("spin") or {}
        a, b = sp.get("from"), sp.get("to")
        if not (isinstance(a, (int, float)) and isinstance(b, (int, float))):
            a = b = e.get("t")
        if not isinstance(a, (int, float)):
            continue
        lo, hi = max(a, t0), min(b, end)
        if hi - lo < TURN_MIN_OVERLAP and not (t0 <= e.get("t", -1) < t1):
            continue
        # 向きは技の欄の向き。CV の数えた向きが混ざる（左に回ってから右に回り直した等）区間では書かない
        dirs = {r.get("dir") for r in sp.get("runs") or []}
        spinning = f"{d}中" if d and dirs <= {turn.get("direction")} else "回転中"
        if hi - lo >= 0.2:
            out.append(((lo + hi) / 2, spinning, 2))
            out.append((lo, "回り始め" if a >= t0 else spinning, 5))
            out.append((hi, "向き直り" if b <= end else spinning, 6))
        else:
            out.append((max(t0, min(e["t"], end)), spinning, 2))
    s1_label = f"終わり（女は{s1}）" if s1 else "終わり"
    out.append((end, s1_label, 3))
    return out


TURN_EDGE = .15   # 回り始め・回り終わりのこの秒数は、写真ではまだ回って見えない


def turning_at(turns, t):
    """t に回っている人の説明（「男 左回り中」「男 左・女 右回り中」）。だれも回っていなければ None"""
    d = {q["by"]: "左" if q["turns"] > 0 else "右" for q in turns or [] if q["t0"] + TURN_EDGE <= t <= q["t1"] - TURN_EDGE}
    if not d:
        return None
    return "・".join(f"{ja} {d[by]}" for by, ja in (("leader", "男"), ("follower", "女")) if by in d) + "回り中"


def spins_at(turns, runs, t):
    """t に回っている人 [{by, dir, side}]（dir = 本人の回る向き、side = 画面のどちら側にいるか。分からなければ None）。女性が先"""
    f = pair_sides.side_at(runs, t, .2)
    out = []
    for by in ("follower", "leader"):
        q = next((q for q in turns if q["by"] == by and q["t0"] <= t <= q["t1"]), None)
        if q:
            out.append({"by": by, "dir": "left" if q["turns"] > 0 else "right",
                        "side": f if by == "follower" or f is None else {"left": "right", "right": "left"}[f]})
    return out


def flow_moments(mv, t0, t1, beat, series, crosses, turns, path=None):
    """流れで読んだ行（story）の見どころ [(t, label, 優先度)]。3D の人形と同じ体の動き（dancePath / danceTurns）だけで選ぶ:
    始まり・終わり（女性の側）、オープンブレイクで 2 人が一番離れた時、左右の入れ替わりごと、
    男女それぞれの 1 回ごとのターン（通りながらの半回転は入れ替わりに含める）"""
    end = max(t0, t1 - 0.05)
    runs = pair_sides.settled_runs(series)
    side = lambda t: SIDE_JA.get(pair_sides.side_at(runs, t, .3))
    named = lambda word, t: f"{word}（女は{side(t)}）" if side(t) else word
    passes = [c for c in crosses if t0 <= c["t"] < t1]
    out = [(t0, named("スタート", t0), 0), (end, named("終わり", end), 3)]
    out += [(c["t"], f"女が{SIDE_JA[c['to']]}へ通る", 1) for c in passes]
    if mv.get("entryMove") == "open_break" and beat:   # 6 の拍の中で（踏んだ後もしばらく離れ続けるので、広げると「7」の写真になる）
        six = t0 + ((6 - start_count_of(mv)) % 8) * beat
        t = pair_sides.widest(path, max(t0 + MIN_KEY_GAP, six - .5 * beat), min(six + .49 * beat, end))
        out += [(t, "オープンブレイク", 1)] if t else []
    for q in turns:
        a, b = max(q["t0"], t0), min(q["t1"], end)
        if b - a < TURN_MIN_OVERLAP or (q["by"] == "follower" and abs(q["turns"]) < .8 and any(q["t0"] - .3 <= c["t"] <= q["t1"] + .3 for c in passes)):
            continue
        out.append(((a + b) / 2, turning_at(turns, (a + b) / 2), 2))
    return out


def pick_frames(cands, t0, t1, n):
    """優先度の順に MIN_KEY_GAP 以上離れたものを n 個まで取り、足りなければ一番広い隙間の真ん中で埋める。
    戻り値 [(t, label|None)]（時刻順。label None は埋めたコマ）"""
    chosen = []
    for t, label, _ in sorted(cands, key=lambda c: (c[2], c[0])):
        if len(chosen) >= n:
            break
        if all(abs(t - c[0]) >= MIN_KEY_GAP for c in chosen):
            chosen.append((t, label))
    end = max(t0, t1 - 0.05)
    while len(chosen) < n:
        pts = sorted([t0, end] + [c[0] for c in chosen])
        gaps = [(b - a, a, b) for a, b in zip(pts, pts[1:])]
        w, a, b = max(gaps)
        if w < 2 * 0.05:
            break
        chosen.append(((a + b) / 2, None))
    return sorted(chosen)


def labeled_frames(mv, t0, t1, beat, series, crosses, events, turns=None, path=None):
    """1つの技のコマ [(t, count, label)]。見どころのコマに説明を付け、間を埋めたコマは拍の説明（On2）。
    turns = summary.danceTurns・path = summary.dancePath（流れで読んだ行だけ。series / crosses も dancePath から作ったものを渡す）"""
    counts = mv.get("counts") or 8
    cands = key_moments(mv, t0, t1, series, crosses, events) if turns is None else flow_moments(mv, t0, t1, beat, series, crosses, turns, path)
    picks = pick_frames(cands, t0, t1, frame_count(counts))
    out = []
    for t, label in picks:
        c = count_of(t, t0, beat, counts, start_count_of(mv))
        if label is None:
            label = turning_at(turns, t) or fill_label(mv, c)
        out.append((t, c, label))
    return out


# ─── めくり（パラパラ漫画）用の密なコマ ─────────────────────────────────────────
# アプリの「めくり」表示は、上半分で技のコマをパラパラ漫画のように流す。見どころ 5 コマだけでは
# 動きが飛ぶので、1/4 拍に 1 コマ（1×8 なら 32 コマ）＋見どころのコマを、小さめの JPEG で別に作る（flip[]）。
# 「&」のコマは half=true・count=直前の拍・label="&"。1/4・3/4 のコマは half=true・count=直前の拍・label=""。
# frames[]（見どころ・カード用）はそのまま残す
FLIP_W, FLIP_H = 360, 540     # 1コマ（2:3）。スマホの上半分に出すには十分で、1枚 20〜40KB 程度
FLIP_JPEG_QUALITY = 72
FLIP_MIN_GAP_BEATS = 0.12     # 拍・&・1/4 のコマと見どころのコマがこれ（拍。1/4 刻みの半分弱）より近ければ、拍のコマは取らない
FLIP_MAX_FRAMES = 80          # 長い技（16 カウント超）でも作りすぎない（8 カウント = 32 コマ）
AND_LABEL = "&"


def flip_times(t0, t1, beat, counts, keys, start_count=1):
    """めくり用のコマの時刻 [(t, count, label, is_key, half)]（時刻順）。
    - 拍のコマ: 技の頭から 1/4 拍ごと（区間の終わりの少し手前まで）。拍の上は On2 の拍の言葉（無ければ空）、
      1/2（&）は half=True・count は直前の拍・label は「&」、
      1/4 と 3/4 は half=True・count は直前の拍・label は空（見出しは直前の拍のまま保つ）
    - 見どころのコマ: keys = labeled_frames の [(t, count, label)]。拍のコマと近いときは見どころを残す
    beat が無ければ見どころだけ"""
    end = max(t0, t1 - 0.05)
    out = [(float(t), c, label or "", True, False) for t, c, label in keys]
    if beat and beat > 0:
        step = beat / 4
        n = int(math.floor((end - t0) / step + 1e-6)) + 1
        gap = FLIP_MIN_GAP_BEATS * beat
        for k in range(n):
            t = t0 + k * step
            if t > end + 1e-6:
                break
            if any(abs(t - kt) < gap for kt, *_ in keys):
                continue
            # 直前の拍（count_of は最寄りの拍なので、拍の頭の時刻で数える）
            cnt = count_of(t0 + (k // 4) * beat, t0, beat, counts, start_count)
            if k % 4 == 0:
                out.append((t, count_of(t, t0, beat, counts, start_count), "", False, False))
            elif k % 4 == 2:
                out.append((t, cnt, AND_LABEL, False, True))
            else:
                out.append((t, cnt, "", False, True))
    out.sort(key=lambda x: x[0])
    if len(out) > FLIP_MAX_FRAMES:
        # 1/4 のコマ → 「&」のコマの順に間引き、まだ多ければ拍のコマを 1 つおきに（見どころは残す）
        over = len(out) - FLIP_MAX_FRAMES
        quarter_pos = [i for i, o in enumerate(out) if not o[3] and o[4] and o[2] != AND_LABEL]
        and_pos = [i for i, o in enumerate(out) if not o[3] and o[4] and o[2] == AND_LABEL]
        drop = set(quarter_pos[:over])
        if len(drop) < over:
            drop |= set(and_pos[:over - len(drop)])
        if len(drop) < over:
            beat_pos = [i for i, o in enumerate(out) if not o[3] and not o[4]]
            drop |= set(beat_pos[1::2][:over - len(drop)])
        out = [o for i, o in enumerate(out) if i not in drop]
    return out


def flip_label(mv, count, label):
    """拍のコマの説明: 見どころの説明が無ければ男の踏む足（fill_label）。「&」のコマは「&」のまま"""
    if label:
        return label
    return fill_label(mv, count)


def render_flip_tile(frame, crop):
    """めくり用の1コマ: 見どころのコマと同じ切り取りで、小さく・時刻は焼かない（流すとちらつくため）"""
    tile = render_tile(frame, crop, None)
    h, w = tile.shape[:2]
    if (w, h) != (TILE_W, TILE_H):
        # 切り取れなかった（フレーム全体）コマは縦横比が違う。黒で 2:3 に収める
        scale = min(TILE_W / w, TILE_H / h)
        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        canvas = np.zeros((TILE_H, TILE_W, 3), np.uint8)
        ox, oy = (TILE_W - nw) // 2, (TILE_H - nh) // 2
        canvas[oy:oy + nh, ox:ox + nw] = cv2.resize(tile, (nw, nh), interpolation=cv2.INTER_AREA)
        tile = canvas
    return cv2.resize(tile, (FLIP_W, FLIP_H), interpolation=cv2.INTER_AREA)


def make_flip(cap, mv, t0, t1, beat, keys, frames, pids, global_box, out_dir, url_prefix, stem, spins=None):
    """1つの技のめくり用コマを書き出し、index.json の flip[] を返す。
    spins(t) = その時刻に回っている人（spins_at。流れで読んだ行だけ）。渦巻き矢印はこれで出す"""
    shots = []
    for t, count, label, is_key, half in flip_times(t0, t1, beat, mv.get("counts") or 8, keys, start_count_of(mv)):
        frame = grab(cap, t)
        if frame is None:
            continue
        fh, fw = frame.shape[:2]
        crop = crop_box(frames, pids, t0, t1, global_box, fw, fh, t)
        name = f"{stem}_f{len(shots):02d}.jpg"
        cv2.imwrite(os.path.join(out_dir, name), render_flip_tile(frame, crop),
                    [cv2.IMWRITE_JPEG_QUALITY, FLIP_JPEG_QUALITY])
        shot = {"t": round(t, 2), "url": f"{url_prefix}/{name}", "label": label if half else flip_label(mv, count, label)}
        if count is not None:
            shot["count"] = count
        if is_key:
            shot["key"] = True
        if half:
            shot["half"] = True
        if spins:
            shot["spin"] = spins(t)
        shots.append(shot)
    return shots


def write_index(out_dir, entries, done):
    """index.json を原子的に書く（読み手が書きかけの JSON を掴まない）。
    done=False は作成中の印で、フロントは揃うまで読み直す"""
    path = os.path.join(out_dir, "index.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": INDEX_VERSION, "complete": done, "moves": entries}, f, ensure_ascii=False, indent=1)
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            # Windows: サーバーが配信中で開いていると置き換えられない。少し待ってやり直す
            time.sleep(0.05 * (attempt + 1))
    os.replace(tmp, path)


def main():
    if len(sys.argv) < 7:
        print(__doc__, file=sys.stderr)
        sys.exit(1)
    video_path, tracks_path, result_path, meas_path, out_dir, url_prefix = sys.argv[1:7]
    # --only=2,5: その番号（1 始まり）の技だけ作る（確かめ用）
    only = None
    flip = True
    for a in sys.argv[7:]:
        if a.startswith("--only="):
            only = {int(x) for x in a[len("--only="):].split(",") if x.strip().isdigit()}
        elif a == "--no-flip":
            flip = False

    with open(result_path, encoding="utf-8") as f:
        routine = (json.load(f) or {}).get("routine") or {}
    moves = routine.get("moves") or []
    if not moves:
        print("no routine.moves; nothing to do", file=sys.stderr)
        return

    summary = {}
    if os.path.exists(meas_path):
        with open(meas_path, encoding="utf-8") as f:
            summary = (json.load(f) or {}).get("summary") or {}
    tracks = {}
    if os.path.exists(tracks_path):
        with open(tracks_path, encoding="utf-8") as f:
            tracks = json.load(f) or {}
    frames = tracks.get("frames", [])
    pids = pair_pids(tracks)
    global_box, _ = pair_bounds(frames, pids)

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        print(f"failed to open video: {video_path}", file=sys.stderr)
        sys.exit(1)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = (cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / fps or None
    if summary.get("danceSegments"):   # 動画が頭に戻った後のコマを最後の技に入れない（scene.py）
        duration = min(duration or 1e9, max(b for _, b in summary["danceSegments"]))

    os.makedirs(out_dir, exist_ok=True)
    # 古い画像を消す前に index を空にしておく（消えた画像を指す index が残らないように）
    write_index(out_dir, [], done=False)
    for old in glob.glob(os.path.join(out_dir, "*.jpg")):
        os.remove(old)

    # 見どころ（左右の入れ替わり・回転）を選ぶ材料: 主ペアの立ち位置の時系列と CV の技イベント
    path = summary.get("dancePath") if all(isinstance(m.get("story"), dict) for m in moves) else None   # 流れで読んだ行は 3D と同じ動きから
    series = pair_sides.path_series(path) if path else pair_sides.follower_series(tracks)
    crosses = pair_sides.crossings(pair_sides.settled_runs(series))
    turns = summary.get("danceTurns") or [] if path else None
    runs = pair_sides.settled_runs(series)
    spins = (lambda t: spins_at(turns, runs, t)) if path else None
    events = [e for e in (summary.get("events") or []) if isinstance(e, dict)]
    grid_beat = ((routine.get("grid") or {}).get("beatSec"))
    beat = grid_beat if isinstance(grid_beat, (int, float)) and grid_beat > 0 else beat_interval(routine, summary)

    entries = []
    windows = move_windows(moves, beat_interval(routine, summary), duration)
    for i, (mv, win) in enumerate(zip(moves, windows)):
        if win is None or (only is not None and i + 1 not in only):
            continue
        t0, t1 = win
        stem = f"{i + 1:02d}_{t0:05.1f}"
        tiles, shots = [], []
        keys = labeled_frames(mv, t0, t1, beat, series, crosses, events, turns, path)
        for t, count, label in keys:
            frame = grab(cap, t)
            if frame is None:
                continue
            # メタデータの寸法は当てにならないことがあるので実フレームの寸法で決める
            fh, fw = frame.shape[:2]
            crop = crop_box(frames, pids, t0, t1, global_box, fw, fh, t)
            tile = render_tile(frame, crop, t)
            name = f"{stem}_{len(tiles)}.jpg"
            cv2.imwrite(os.path.join(out_dir, name), tile, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
            tiles.append(tile)
            shot = {"t": round(t, 2), "url": f"{url_prefix.rstrip('/')}/{name}", "label": label}
            if count is not None:
                shot["count"] = count
            shots.append(shot)
        if not tiles:
            continue
        cv2.imwrite(os.path.join(out_dir, f"{stem}.jpg"), strip_of(tiles), [cv2.IMWRITE_JPEG_QUALITY, 78])
        entry = {
            "index": i, "start": round(t0, 2), "end": round(t1, 2),
            "url": f"{url_prefix.rstrip('/')}/{stem}.jpg",
            "frames": shots,
        }
        if flip:
            entry["flip"] = make_flip(cap, mv, t0, t1, beat, keys, frames, pids, global_box,
                                      out_dir, f"{url_prefix.rstrip('/')}", stem, spins)
        entries.append(entry)
        # 1枚できるたびに index.json を書き直す（作っている途中にレポートを開いても、できた分の写真は出る）
        write_index(out_dir, entries, done=False)
    cap.release()

    write_index(out_dir, entries, done=True)
    print(f"done: {len(entries)}/{len(moves)} moves", file=sys.stderr)


if __name__ == "__main__":
    main()
