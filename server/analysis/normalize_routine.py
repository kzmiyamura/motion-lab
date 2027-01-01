#!/usr/bin/env python3
"""
Claude が書いた result.json の routine.moves を、振付シートとして踊れる形に整える（決定的な後処理）。

Claude の routine は技イベントの時刻（CBL・ターンの瞬間）から作るので、
  - 技の境目が拍・8カウントの頭に乗らない（「1-16」なのに 4 秒、1-8 が 1 秒おきに 2 つ 等）
  - 1×8 に満たない細切れの行・同じ技の重複行が並ぶ
  - 計測の誤差で回転数が大きすぎる（3回転・4½回転）
  - 技名が長い説明文になる
ことがある。ここでそれを機械的に直す:

1. 8カウント（1×8）の長さを決める: 音声のビート格子があれば 8 拍。無ければ（画面収録など無音）
   CV の左右入れ替わり（summary.events の CBL）が 8 カウントの同じ位置（On2 の CBL なら女が 2 で男の横を通る）に
   最もよく揃う周期・位相（・ゆっくりしたテンポの変化）を、Claude の routine の間隔を目安に探す。
   入れ替わりが少ない・揃わないときは、routine の間隔の中央値から推定し技の頭の時刻に合わせる（従来）
2. 位相（8カウントの頭がどこか）: 音声なら技の頭の時刻が最もよく乗る拍。入れ替わりで当てたならそれで決まる。
   各技の start を最寄りの 8 カウントの頭へ寄せる。入れ替わりで当てたときは、Claude の行の順番を保ったまま
   CBL 系の行が入れ替わりのある 8 カウントに来るよう前後にずらす（Claude の行の時刻が 1 行ずれることがある）。
   音声の格子でも、位相は音のまま、行の割り当てだけ同じように CV の入れ替わりに合わせる
3. 同じ頭に寄った技は 1 行にまとめる（ターン・パスがある方を主にする）。counts は次の技の頭までの 8 の倍数
4. 回転数の普通の回数（事前分布: CBL ½・CBL＋ターン 1½（ダブルは 2½）・その場のターン 1（ダブル 2）、
   docs/salsa-knowledge/on2-timing-and-terms.md §5・§8-4）は、数が無いときの穴埋めにだけ使う（寄せて減らさない）。
   2 回転を上限にし（強い証拠があれば 3 回転まで）、使える拍より多い回転は採らない（多回転でも 1 回転 ≈ 1 拍が最短。
   CV の回転区間があればその拍数、無ければ半分の 8 カウント = 4 拍）。削ったら自信を下げて「?」が付くようにする
5. 技名は全角 14 文字以内に縮める（括弧書きを落とし「クロスボディリード」→「CBL」等）
6. 各技に、カウントごとに男女が何をするかの短い行（steps）を付ける。Claude が書いていればそれを使い、
   無ければ技の種類・回転・通る側から決まった言い回しで埋める。
   On1/On2 は Claude が on1/on2 と書いていればそれ、無い・unclear なら On2（ユーザーの動画は基本 On2）。
   On2 では、ペアの決まった技（ベーシック・CBL 系・ターン・コパ等、TEMPLATE_FIRST）は Claude の行でも
   決まった言い回しに置き換える。リードする手（男の左手/右手）・女が男のどちら側を抜けるか・
   回る向きを欄の値から書くので、図や写真の説明と食い違わない（Claude の行は「手を上げる」だけのことがある）
7. 立ち位置: tracks.json の主ペアの腰の位置から、各行の始まりと終わりで女性が画面の左右どちらにいたか
   （sides.followerStart / followerEnd）と、行の中で入れ替わった時刻（sides.swapAt）を付ける（pair_sides.py）
8. パスの整合: 左右が入れ替わったのにパスの無い技（ベーシック・その場のターン）は CBL 系に付け替え、
   CBL 系なのに入れ替わっていなければ種類はそのままで「?」を付ける（passCheck に印）。
   インサイドターンは CBL と組むのが普通なので、その場のインサイドターンで入れ替わりが無ければ、前後半分の
   8 カウント以内の持ち主の無い入れ替わりを取って CBL＋インサイドにし、それも無ければ「?」を付ける。
   1×8 に入れ替わりが入った other / wrap / copa の行は CBL 系にし、2 回なら「CBL×2」（通る側が逆なら「CBL＋逆CBL」）
   女性のターンが主: 男のターンの行・ベーシック・持ち替えの行に女性の CV のターンがあれば女性のターンを turn にし、
   男のターンは leaderTurn に移す（「?」を付ける）
9. 回る向き: 右回り = 回る人自身の右へ = 上から見て時計回り。女性のターンは向きだけでインサイド/アウトサイドを
   決める（turn.kind。左回り = インサイド・右回り = アウトサイド。つなぎ手が変わっても同じ。サルサの主流の
   Dance Dojo の呼び方。docs/salsa-knowledge/on2-timing-and-terms.md §3）。本文（steps・回転の欄）は
   左回り/右回りを主に書き、インサイド/アウトサイドは技名とラベルに添える。
   手がデータに無くても、CV が男の頭上の手を見ていれば普通のつなぎ（男の左手×女の右手 / 男の右手×女の左手）を
   推してリードする手に使う（inferredHold・holdSource="inferred"。同じ側の手どうし・クロスが見えていれば推さない）

元の行は routine.rawMoves に残す（何度実行しても rawMoves から作り直すので結果は同じ）。

Usage: python normalize_routine.py <result.json> <measurements.json> [--default-onbeat=on2] [--tracks=<tracks.json>] [--row-start=5|1]
（行の頭は既定でカウント 5。--row-start=1 で従来の 1-8）
  result.json をその場で書き換える。routine.moves が無ければ何もしない。
  --tracks を省くと measurements.json の隣の measurements.tracks.json を読む（無ければ 7・8 は省く）
"""
import bisect
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pair_sides  # noqa: E402


NAME_MAX = 14
MIN_UNIT8 = 1.6     # 1×8 の秒数の下限（≒ 300 BPM）
MAX_UNIT8 = 6.0     # 上限（≒ 80 BPM）
DEFAULT_UNIT8 = 8 * 60 / 170
MAX_ROT = 2.0
MAX_ROT_STRONG = 3.0
STRONG_CONF = 0.7
CV_AGREE_SEC = 1.5  # Claude の行の始まりからこの秒数以内に回り始めた CV のターンを「同じターン」とみなす（回転数の裏付け）
LOW_CONF = 0.35

# 無音の動画で、CV の左右入れ替わり（summary.events の CBL）から格子を当てるときの設定
SWAP_MIN = 8               # 入れ替わりがこれ未満なら使わない（routine の間隔から推定する従来の方法へ）
SWAP_MIN_R = 0.2           # 当てた周期での入れ替わりの位相の揃い方（Rayleigh R）がこれ未満なら使わない
SWAP_MIN_Z = 4.5           # 入れ替わりの Rayleigh z = n·R² がこれ未満なら使わない（2026-10-05 まで入れ替わり＋ターンで 7.5）。
                           # でたらめな時刻（51 個・156 秒、60 回）でも周期を振れば z は中央値 4.0・90% 点 5.8 になり、
                           # 1230b3d5 の本物（5.2）と見分ける力は弱い。「揃わない時刻の山を落とす」程度の門で、
                           # 偶然との区別は SWAP_MIN 個以上・SWAP_MIN_R に任せる（README 26）→ SWAP_MIN_Z2 を足した（README 27）
SWAP_MIN_Z2 = 2.5          # 偶然の門: 当てた周期の 2 倍の揃い（8 カウントの同じ所と 4 拍後。On2 の 1 行 2 回の通過）の
                           # Rayleigh z2 がこれ未満なら使わない。z2 は周期を探していないので偶然なら P(z2 ≥ x) ≈ e^−x。
                           # でたらめな時刻（50 個・158 秒、300 回 × 2 種類）で z ≥ 4.5 を通るのが 28〜30% → z2 ≥ 2.5 も足して 3〜5%。
                           # 1230b3d5 の本物は 10 版すべて 3.8〜7.1（PTS の版 6.8）、1 つ抜き 50 通り・1 つ足し 30 通りも全部通る
SWAP_PERIOD_RANGE = 0.25   # 周期を routine の目安の ±25% で探す
SWAP_PERIOD_STEP = 0.002   # 秒。156 秒で 60 個の 8 カウントなら、0.002 秒の差が終わりで 0.12 拍になる
SWAP_PRIOR = 0.1           # 目安から離れた周期への小さな罰（同じくらい揃うなら目安に近い方）
SWAP_DRIFT_MAX = 2.0       # テンポの変化: 終わりまでに等速の格子から最大 2 個分の 8 カウントずれてよい
                           # （周期の当てはめで吸収しきれずに残るずれは drift の ⅛ 程度。¾ 以下なら等速で足りる）
DRIFT_MIN_GAIN = 0.05      # drift を入れるのは R がこれ以上良くなるときだけ（ノイズへの当てはめすぎを防ぐ）
SWAP_FIT_TURNS = False     # 周期（と揃っているかの判定）に女性のターンの時刻も使うか。使うと z が門（当時 7.5）すれすれ
                           # （1230b3d5 で 7.55）になり、ターンが 1 つ増減するだけで格子ごと捨てて従来の方法へ落ちた
                           # （入れ替わり 1 つ抜き 32/51・ターン 1 つ抜き 17/33・1 つ足し 21/40 通り）。入れ替わりだけなら 0 通り（README 26）
SWAP_OUTLIER_BEATS = 0.0   # 平均位置からこの拍数より離れた入れ替わりを外して当て直す（0 = 外さない）。2.5 拍・2 回で
                           # 1230b3d5 が良くなる組み合わせもあるが、2.0 / 3.0 / 1 回では行の一致が 1 つ減る（際どいので既定は外さない）
SWAP_OUTLIER_ITERS = 2
SWAP_MIN_INLIERS = 0.5     # 外した後に残る入れ替わりの割合の下限（これ未満になるなら外さない）
# 区間ごとの局所位相（30〜40 秒おきの区分線形の補正）も試したが入れていない（1230b3d5 で同点か悪化）。
# 正解の通過が後半ほど遅く数えられるのは、CV の入れ替わりの遅れが 0.9 秒 → 0.2 秒と縮むためで、CV の入れ替わり
# 自体は今の格子で平らに並ぶ（docs/salsa-knowledge/README.md 反映済み 7）
SWAP_BEAT = 4.25           # CV の入れ替わり時刻が来る、8 カウントの頭からの拍数（下の説明）
# SWAP_BEAT: Eddie Torres の On2 の CBL では、男は 6 で前へブレイクして 7〜1 で左へ約 90° 開き、
# 女は 1〜3 で横断して 2 で男の左側を通る（腰の左右が入れ替わる）。½ 回って 3 前後で線に戻り、5 で着地する
# （docs/salsa-knowledge/on2-timing-and-terms.md §2.2・§8-2）。
# CV の入れ替わり時刻（detect_cbl）は「入れ替わった後に 2 人とも見えた最初のコマ」なので本当の入れ替わりより
# 遅れる（正解表で平均 +3 拍ほど）。値は正解表で決めた（1230b3d5 は On2。eval_routine_grid.py、ジョブ 581ef6a2 /
# 2f4b6919）: 4.25 で正解の入れ替わりの平均がカウント 2.2（581ef6a2）/ 2.2（2f4b6919）。4.0 → 2.0、5.0 → 3.0。
# 以前は On1 の数え方を写した「5 で通る」（7.0）にしていた。その頃と比べて（立ち位置を読む拍・その場のターンを
# 近くの入れ替わりで CBL＋ターンにする処理も合わせて）行の一致は 581ef6a2 で 0.879 → 0.914、2f4b6919 で
# 0.807 → 0.786、正解の CBL を覆う行の再現率は 0.90 → 0.97 / 0.83 → 0.83。
# 4.0 は 2f4b6919 で行の一致 0.754、5.0（通過 = 3）は 581ef6a2 で 0.845 に落ち、3.0（通過 = 1）は両方で大きく
# 落ちる（8 カウントの境目が入れ替わりの集まりの真ん中に来る）
SWAP_BEAT_REFINED = 3.5    # refine_events.py が入れ替わりの時刻を通過の瞬間（隠れていた区間の真ん中）に取り直したとき。
                           # 581ef6a2 で 2.0〜4.25 を振って 3.5 が最良（それでも 4.25 の 10fps より下。取り直しは既定で無効）
REFINED_MIN_SHARE = 0.5    # CV の入れ替わりのうちこの割合以上が取り直し済み（tCoarse あり）なら SWAP_BEAT_REFINED を使う
BPM_MIN = 150.0            # サルサとして数えるテンポの範囲（踊られるのは大半が 160〜220。video-analysis-cues.md §2.6）
BPM_MAX = 250.0
HALF_TEMPO = (75.0, 125.0)  # この範囲のテンポは 2 拍を 1 拍と数えた値（半分のテンポ）なので 2 倍にする
DOWNBEAT_MIN_CONF = 0.6    # beatGrid.downbeat（beat_phase.py）の自信がこれ以上なら、その位置を 8 カウントの頭にする
                           # （analyze_beats.DOWNBEAT_MIN_CONF と同じ値。未満なら従来どおり技の頭に合う拍を選ぶ）
TRUSTED_DOWNBEAT_SOURCES = ("audio", "audio+dance", "feet", "manual")   # 行の頭を通過の位置で補正し直さない downbeat の出どころ
DEFAULT_TIMING = "on2"    # Claude が on1/on2 を書かなかった（unclear）ときの数え方。ユーザーの動画は基本 On2
SWAP_ALIGN_WEIGHT = 1.0    # 行を入れ替わりに合わせ直すとき、CBL 系の行と入れ替わりの有無が食い違う罰
SWAP_SHIFT_WEIGHT = 0.5    # 同じく、行を元の時刻から 1 行ぶん動かす罰（1 行ずらして食い違いが 1 つ減るなら動かす）
SWAP_MERGE_WEIGHT = 1.0    # 同じく、2 行を同じ 8 カウントにまとめる罰（Claude の行が 1 つ消える）

DEFAULT_NAME = {
    "basic": "ベーシック", "cbl": "CBL", "cbl_inside_turn": "CBL＋インサイド",
    "cbl_outside_turn": "CBL＋アウトサイド", "reverse_cbl": "逆CBL", "right_turn": "右ターン",
    "left_turn": "左ターン", "inside_turn": "インサイドターン", "outside_turn": "アウトサイドターン",
    "leader_turn": "男性ターン", "copa": "コパ", "hand_change": "持ち替え", "wrap": "ラップ",
    "hammerlock": "ハンマーロック", "shadow": "シャドウ", "dip": "ディップ", "shine": "シャイン",
    "other": "その他",
}
LIGHT_MOVES = {"basic", "shine", "other", "hand_change"}
CBL_MOVES = {"cbl", "cbl_inside_turn", "cbl_outside_turn", "reverse_cbl"}   # 男女の左右が入れ替わる技
IN_PLACE_TURNS = {"right_turn", "left_turn", "inside_turn", "outside_turn"}  # 女性がその場で回る（左右は変わらない）
# On2 で決まった言い回し（手・通る側・回る向き入り）を Claude の steps より優先する技。
# 欄の値（hold・passSide・turn・立ち位置）から作るので、図・写真の説明と食い違わない
TEMPLATE_FIRST = CBL_MOVES | IN_PLACE_TURNS | {"basic", "leader_turn", "copa"}
SIDE_WORD = {"left": "左", "right": "右"}


# ---------------------------------------------------------------- 周期と位相

def _num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def grid_from_beats(summary):
    """音声のビート格子 → (1×8 の秒数, 拍の秒数, 最初の拍の秒)。無ければ None"""
    g = (summary or {}).get("beatGrid") or {}
    beat = g.get("beatIntervalSec")
    if not _num(beat):
        bpm = g.get("bpm")
        beat = 60.0 / bpm if _num(bpm) and bpm > 0 else None
    # 半分のテンポ（2 拍を 1 拍）はここでは直さない: analyze_beats.py が 140〜230 BPM の中でしか探さないので起きない
    if not _num(beat) or not (MIN_UNIT8 / 8 <= beat <= MAX_UNIT8 / 8):
        return None
    first = g.get("firstBeatSec")
    return 8 * beat, beat, float(first) if _num(first) else 0.0


def downbeat_from_beats(summary):
    """音声のビート格子に付いたカウント 1 の位置（beat_phase.py）。自信が DOWNBEAT_MIN_CONF 未満・無ければ None"""
    db = ((summary or {}).get("beatGrid") or {}).get("downbeat")
    if not isinstance(db, dict) or not _num(db.get("sec")) or not _num(db.get("confidence")):
        return None
    return db if db["confidence"] >= DOWNBEAT_MIN_CONF else None


def salsa_unit8(u):
    """1×8 の秒数の目安を、サルサのテンポ（BPM_MIN〜BPM_MAX）に直す。半分のテンポ（75〜125 BPM 相当）は倍速にし、
    範囲の外は端に寄せる。None はそのまま"""
    if not _num(u) or u <= 0:
        return u
    bpm = 8 * 60 / u
    if HALF_TEMPO[0] <= bpm <= HALF_TEMPO[1]:
        bpm *= 2
    bpm = min(max(bpm, BPM_MIN), BPM_MAX)
    return 8 * 60 / bpm


def unit8_from_routine(moves):
    """Claude の routine から 1×8 の秒数の目安（各行の長さ ÷ 8カウントの数 の中央値）"""
    vals = []
    for a, b in zip(moves, moves[1:]):
        s0, s1 = a.get("start"), b.get("start")
        if not (_num(s0) and _num(s1)) or s1 <= s0:
            continue
        c = a.get("counts")
        n8 = max(1, round(c / 8)) if _num(c) and c > 0 else 1
        vals.append((s1 - s0) / n8)
    if not vals:
        return None
    vals.sort()
    u = vals[len(vals) // 2]
    return min(max(u, MIN_UNIT8), MAX_UNIT8)


def snap_cost(starts, period, phase):
    """各 start と最寄りの格子線との距離（周期で割った値）の二乗和"""
    tot = 0.0
    for s in starts:
        d = (s - phase) / period
        tot += (d - round(d)) ** 2
    return tot


def best_phase(starts, period, candidates):
    return min(candidates, key=lambda p: (snap_cost(starts, period, p), p))


AUDIO_SWAP_PHASE = True   # 拍はあるが 8 カウントの頭（downbeat）が決まらないとき、位相を CV の入れ替わりで決める（下の関数）
SWAP_PHASE_MIN = 3        # 入れ替わりがこの数以上あるときだけ
SWAP_PHASE_CONC = 0.5     # 入れ替わりの位相のまとまり（1 = 全部同じ位置）がこれ以上のときだけ


def audio_phase_from_swaps(swaps, period, beat, first, swap_beat):
    """音の拍（first + beat×k）のうち、CV の入れ替わりが 8 カウントの頭から swap_beat 拍目に来る位相。
    決まらなければ None（呼び側は従来の技の頭に合う拍を選ぶ）。
    技の頭に合わせる位相は、Claude の行の時刻が 1 拍ずれているだけで入れ替わりが 8 カウントの境目に
    乗り、行の割り当て（align_to_swaps）が全部 1 マスずれて hold が崩れる（img1884 を古い CV 出力で測ったとき）"""
    if not AUDIO_SWAP_PHASE or len(swaps) < SWAP_PHASE_MIN:
        return None
    ang = [2 * math.pi * ((s - first) / period) for s in swaps]
    c = sum(math.cos(a) for a in ang) / len(ang)
    s_ = sum(math.sin(a) for a in ang) / len(ang)
    if math.hypot(c, s_) < SWAP_PHASE_CONC:
        return None
    mean_t = first + math.atan2(s_, c) / (2 * math.pi) * period
    k = round((mean_t - swap_beat * beat - first) / beat)
    return first + beat * k


def fit_grid(starts, unit_guess):
    """拍が分からないとき: 周期を目安の ±12% で探し、位相も合わせる。
    周期が短いほど誤差は小さくなりがちなので、格子線のうち技の頭が来ない線の割合も罰する"""
    best = None
    for k in range(-12, 13):
        period = unit_guess * (1 + k / 100)
        if not (MIN_UNIT8 <= period <= MAX_UNIT8):
            continue
        phases = [period * i / 32 for i in range(32)]
        phase = best_phase(starts, period, phases)
        err = snap_cost(starts, period, phase) / max(1, len(starts))
        idx = {round((s - phase) / period) for s in starts}
        span = (max(idx) - min(idx) + 1) if idx else 1
        empty = 1 - len(idx) / span
        score = err + 0.15 * empty
        if best is None or score < best[0] - 1e-12:
            best = (score, period, phase)
    if best is None:
        return unit_guess, 0.0
    return best[1], best[2]


# ---------------------------------------------------------------- CV の入れ替わりから格子を当てる（無音のとき）

def swap_times(summary):
    """measurements.json の summary.events から CV の左右入れ替わり（CBL）の時刻。
    SWAP_BEAT は腰の交差の時刻で合わせてあるので、通過に寄せた t ではなく tCross（あれば）を使う"""
    ev = (summary or {}).get("events") or []
    return sorted(cross_t(e) for e in ev if isinstance(e, dict) and e.get("type") == "CBL" and _num(e.get("t")))


def cross_t(e):
    """CBL イベントの腰の交差の時刻（tCross が無い古い出力は t）"""
    return e["tCross"] if _num(e.get("tCross")) else e["t"]


def swap_beat_for(summary):
    """CV の入れ替わりの時刻が来る拍。refine_events.py で取り直した（tCoarse がある）入れ替わりが多ければ
    SWAP_BEAT_REFINED、そうでなければ 10fps の遅れ込みの SWAP_BEAT"""
    ev = [e for e in (summary or {}).get("events") or []
          if isinstance(e, dict) and e.get("type") == "CBL" and _num(e.get("t"))]
    refined = sum(1 for e in ev if _num(e.get("tCoarse")))
    return SWAP_BEAT_REFINED if ev and refined >= REFINED_MIN_SHARE * len(ev) else SWAP_BEAT


def swap_times_any(summary):
    """入れ替わりの時刻（取り直した時刻と元の 10fps の時刻の両方）。tracks.json の左右の入れ替わりと照らすのに使う"""
    out = set(swap_times(summary))
    for e in (summary or {}).get("events") or []:
        if isinstance(e, dict) and e.get("type") == "CBL" and _num(e.get("tCoarse")):
            out.add(e["tCoarse"])
    return sorted(out)


def turn_times(summary):
    """同じく女性のターンの時刻（周期の手がかりを増やすのに使う）"""
    ev = (summary or {}).get("events") or []
    return sorted(e["t"] for e in ev if isinstance(e, dict) and e.get("type") == "Turn"
                  and e.get("by") == "follower" and _num(e.get("t")))


def grid_cycles(t, period, drift, span):
    """時刻 t までに進んだ 8 カウントの数（格子の位相）。drift はテンポのゆっくりした変化で、
    動画の終わりまでに位相が等速の格子から何 8 カウントずれるか"""
    return t / period + drift * (t / span) ** 2


def swap_concentration(swaps, period, drift=0.0, span=1.0):
    """入れ替わりが 8 カウントの同じ位置に集まっている度合い（Rayleigh の R、0〜1）と、その平均位置（周期の割合）"""
    if not swaps:
        return 0.0, 0.0
    c = s = 0.0
    for t in swaps:
        a = 2 * math.pi * grid_cycles(t, period, drift, span)
        c += math.cos(a)
        s += math.sin(a)
    c, s = c / len(swaps), s / len(swaps)
    return math.hypot(c, s), (math.atan2(s, c) / (2 * math.pi)) % 1


SWAP_PROVISIONAL = True    # 門（z・R・z2）で落ちた無音の動画に、事前範囲＋入れ替わりの最良値で暫定の格子を出す（カウントに「?」を付ける）
SWAP_TEMPO_RANGE = (2.18, 3.0)   # 暫定の格子で周期を探す範囲（秒）。160〜220 BPM（video-analysis-cues §2.6）。GT からは決めていない
                           # 門は変えない: n≈10 の入れ替わりは帰無で z が中央 2.3〜3.2・95%点 4.7〜5.8 になり、門を下げると偽陽性が 25〜45% に増える。
                           # 暫定は「偶然（count 0.25）よりまし」の推定で、確定ではない（grid.provisional = True）


def fit_grid_to_swaps(swaps, unit_guess, duration, turns=(), swap_beat=SWAP_BEAT, chance_gate=True, force=False,
                      period_range=None):
    """CV の入れ替わり時刻に 8 カウントの格子を当てる。CBL なら入れ替わりは毎回 8 カウントの同じ所
    （On2 は 2 で女が男の横を通る）に来るので、周期を目安の ±SWAP_PERIOD_RANGE で振って位相が最も揃う周期を取る。
    SWAP_FIT_TURNS なら周期（と揃っているかの判定）に女性のターン（turns）も足すが、既定では足さない
    （ターンを足すと z が門すれすれになり、ターン 1 つの増減で格子ごと捨てていた。README 26）。
    8 カウントの頭（位相）はいつも入れ替わりだけで決める（ターンは 1-3 で回る技もあり位置が決まらない）。
    SWAP_OUTLIER_BEATS > 0 なら、平均位置から外れた入れ替わりを外して当て直す（既定は外さない）。
    テンポがゆっくり変わる（drift）ことも許すが、揃い方が DRIFT_MIN_GAIN 以上良くなるときだけ。
    戻り値 {period, drift, span, head0, R, z} か、入れ替わりが少ない・揃わないとき None"""
    if len(swaps) < SWAP_MIN or not unit_guess:
        return None
    use_turns = list(turns or ()) if SWAP_FIT_TURNS else []
    events = sorted(list(swaps) + use_turns)
    span = max(duration or 0, events[-1], 1.0)
    fit = _search_period(events, unit_guess, span, period_range)
    if fit is None:
        return None
    period, drift, r_best = fit
    z = len(events) * r_best ** 2
    if z < SWAP_MIN_Z and not force:
        return None
    used = sorted(swaps)
    if SWAP_OUTLIER_BEATS > 0:
        used, refit = reject_swap_outliers(swaps, use_turns, unit_guess, span, period, drift)
        if refit is not None:
            period, drift, _ = refit
    r_swap, mean = swap_concentration(used, period, drift, span)
    if r_swap < SWAP_MIN_R and not force:
        return None
    # 偶然の門（README 27）: On2 の入れ替わりは 8 カウントの同じ所か、その 4 拍後（1 行に 2 回通る）に来るので、
    # 当てた周期の半分（4 拍）でも揃う。周期は z（1 倍の揃い）を最大にするよう探したので、でたらめな時刻でも z は
    # 大きく出るが、2 倍の揃い z2 は探していないので偶然なら指数分布（P(z2 ≥ x) ≈ e^−x）になる
    # 時刻が コマ番号 / fps（2026-10-05 より前のジョブ）だと入れ替わりが最大 1 秒ずれて z2 が崩れる（1230b3d5 で 0.5〜0.9）ので、
    # chance_gate=False（measurements の summary.frameClock が "pts" でない）ときは掛けない
    z2 = len(used) * swap_harmonic(used, period, drift, span, 2) ** 2
    if chance_gate and z2 < SWAP_MIN_Z2 and not force:
        return None
    # 入れ替わりの平均位置が 8 カウントの SWAP_BEAT 拍目に来るように頭を決める
    head0 = (mean - swap_beat / 8) % 1
    out = {"period": period, "drift": drift, "span": span, "head0": head0, "R": r_swap, "z": z, "z2": z2}
    if len(used) != len(swaps):
        out["inliers"] = len(used)
    return out


def swap_harmonic(swaps, period, drift=0.0, span=1.0, k=2):
    """入れ替わりの位相の k 倍の揃い方（k = 2 なら 8 カウントの同じ所と 4 拍後を同じに数える Rayleigh R）"""
    if not swaps:
        return 0.0
    c = s = 0.0
    for t in swaps:
        a = 2 * math.pi * k * grid_cycles(t, period, drift, span)
        c += math.cos(a)
        s += math.sin(a)
    return math.hypot(c, s) / len(swaps)


def _search_period(events, unit_guess, span, period_range=None):
    """events の位相が最も揃う周期（と drift）を探す。戻り値 (period, drift, R) か None。
    period_range=(lo, hi) なら Claude の目安に依らずその範囲（秒）で探す（目安への罰も付けない）"""
    def score(p, q):
        r, _ = swap_concentration(events, p, q, span)
        if period_range:
            return r, r
        return r - SWAP_PRIOR * abs(math.log(p / unit_guess)), r

    if period_range:
        lo, hi = period_range
    else:
        # 周期は目安の ±SWAP_PERIOD_RANGE、かつサルサのテンポ（BPM_MIN〜BPM_MAX）の中で探す
        lo = max(MIN_UNIT8, 8 * 60 / BPM_MAX, unit_guess * (1 - SWAP_PERIOD_RANGE))
        hi = min(MAX_UNIT8, 8 * 60 / BPM_MIN, unit_guess * (1 + SWAP_PERIOD_RANGE))
    if lo > hi:
        return None
    cands = []
    p = lo
    while p <= hi + 1e-9:
        cands.append(p)
        p += SWAP_PERIOD_STEP
    best = max(((score(p, 0.0), p) for p in cands), key=lambda x: x[0][0])
    (_, r0), period = best
    drift = 0.0
    r_best = r0
    if SWAP_DRIFT_MAX > 0:
        # drift q は真ん中あたりの周期も q/span ほど変えるので、周期も ±4% 振り直す
        p0 = period
        for i in range(-40, 41):
            p = p0 * (1 + i * 0.001)
            for j in range(-round(SWAP_DRIFT_MAX / 0.1), round(SWAP_DRIFT_MAX / 0.1) + 1):
                q = j * 0.1
                r, _ = swap_concentration(events, p, q, span)
                if r > r_best + 1e-9 and (q == 0 or r >= r0 + DRIFT_MIN_GAIN):
                    r_best, period, drift = r, p, q
    return period, drift, r_best


def swap_phase_resid(t, period, drift, span, mean):
    """入れ替わり t の位相の、平均位置 mean（周期の割合）からのずれ（拍、−4〜+4）"""
    d = (grid_cycles(t, period, drift, span) - mean) % 1
    return (d - 1 if d > 0.5 else d) * 8


def reject_swap_outliers(swaps, turns, unit_guess, span, period, drift):
    """平均位置から SWAP_OUTLIER_BEATS 拍より離れた入れ替わり（1 行の 2 回目の通過・誤検出・遅れた交差）を外して、
    周期と位相を当て直す（SWAP_OUTLIER_ITERS 回まで）。外れが多すぎる（残りが SWAP_MIN_INLIERS 未満）なら外さない。
    戻り値 (使った入れ替わり, (period, drift, R) か None)"""
    used, refit = sorted(swaps), None
    for _ in range(SWAP_OUTLIER_ITERS):
        _, mean = swap_concentration(used, period, drift, span)
        keep = [t for t in swaps if abs(swap_phase_resid(t, period, drift, span, mean)) <= SWAP_OUTLIER_BEATS]
        if len(keep) < max(SWAP_MIN, SWAP_MIN_INLIERS * len(swaps)) or keep == used:
            break
        fit = _search_period(sorted(keep + list(turns)), unit_guess, span)
        if fit is None:
            break
        used, refit = keep, fit
        period, drift = fit[0], fit[1]
    return used, refit


PHASE_FIX = True           # 行の頭の位相を通過の位置で補正する（phase_shift_beats。行の割り当ては補正前の格子のまま）
PHASE_PASS_BEAT = 1.5      # On2 は女が 2 で男の横を通り、腰が重なる瞬間はカウント 2.5（頭から 1.5 拍）
PHASE_CV_DELAY_SEC = 0.4   # CV の入れ替わり（tCross）は本当の通過より遅れる（正解表で中央値 +0.40 秒。refine_events.py の説明）
PHASE_MIN_Z = 3.0          # 通過の位置の揃い方 z = n·R²（Rayleigh）の下限。これ未満（偶然と区別できない）なら補正しない。
                           # 通過が 1 件だけでは z = 1 なので補正されない（1 件の位置では位相は決められない）
PHASE_MAX_SHIFT = 2.0      # 補正の最大（拍。4.0 だと count は少し上がるが img1884 で cbl が 1 つ落ちる）


PHASE_DELAY_EST = False    # CV の遅れを動画ごとに推定する（cv_delay_estimate）。README 41: 推定が正解から逆算した遅れと合わず既定は切る（True で試せる）
PHASE_DELAY_MIN_N = 4      # 推定に使う入れ替わりの数の下限
PHASE_DELAY_SPREAD = 0.2   # 各入れ替わりの推定のばらつき（中央絶対偏差、秒）がこれ以上なら信頼しない
PHASE_DELAY_RANGE = (0.0, 0.5)   # 1 件ごとの推定の有効範囲（秒）。外れたものは捨てる
PHASE_DELAY_MAX_GAP = 0.6  # 腰の X の並びが入れ替わった前後のコマの間隔の上限（秒。隠れが長いと補間できない）


def cv_delay_estimate(tracks, swaps):
    """CV の入れ替わり（腰の交差 tCross）が本当の通過より遅れる秒数を、動画の中の手がかりだけで推定する。
    2 人の腰の X の差 dx が、tCross の直前の読めたコマ → 直後の読めたコマの間で 0 を横切る時刻を線形補間で求め、
    tCross − その時刻の中央値（tCross は「入れ替わった後に 2 人とも見えた最初のコマ」なので補間の方が早い）。
    戻り (遅れ, 件数)。信頼できない（件数・ばらつき・隠れが長い）ときは (None, 件数)"""
    frames = (tracks or {}).get("frames") if isinstance(tracks, dict) else None
    if not frames or not swaps:
        return None, 0
    ser = []
    for f in frames:
        p = {k.get("pid"): k.get("hipX") for k in f.get("kept") or [] if isinstance(k, dict) and _num(k.get("hipX"))}
        if 0 in p and 1 in p and _num(f.get("t")):
            ser.append((f["t"], p[0] - p[1]))
    if len(ser) < 3:
        return None, 0
    ts = [s[0] for s in ser]
    vals = []
    for tc in swaps:
        i = bisect.bisect_left(ts, tc - 0.05)   # tc 以後の最初のコマ（tc 自身を含む）
        for j in range(min(i, len(ser) - 1), 0, -1):
            if ts[j - 1] < tc - 1.5:
                break
            (t0, d0), (t1, d1) = ser[j - 1], ser[j]
            if t1 > tc + 0.05 + 0.5:
                continue
            if d0 * d1 < 0 and t1 - t0 <= PHASE_DELAY_MAX_GAP:
                z = t0 + (t1 - t0) * abs(d0) / (abs(d0) + abs(d1))
                v = tc - z
                if PHASE_DELAY_RANGE[0] <= v <= PHASE_DELAY_RANGE[1]:
                    vals.append(v)
                break
    if len(vals) < PHASE_DELAY_MIN_N:
        return None, len(vals)
    vals.sort()
    m = vals[len(vals) // 2] if len(vals) % 2 else (vals[len(vals) // 2 - 1] + vals[len(vals) // 2]) / 2
    mad = sorted(abs(v - m) for v in vals)[len(vals) // 2]
    if mad >= PHASE_DELAY_SPREAD:
        return None, len(vals)
    return m, len(vals)


def phase_shift_beats(starts, beat, swaps, delay=None):
    """行の頭（starts、8 カウントの頭の時刻）から見た CV の入れ替わりの位置（8 拍周期の円周平均）が、On2 の期待の位置
    （頭から PHASE_PASS_BEAT 拍 + CV の遅れ delay 秒。None なら PHASE_CV_DELAY_SEC）に来るようにするための、行の頭を遅らせる拍数（−4〜+4）。
    入れ替わりが 8 カウントの同じ所に集まっていない（z < PHASE_MIN_Z）ときは補正できないので 0"""
    if delay is None:
        delay = PHASE_CV_DELAY_SEC
    if not PHASE_FIX or not swaps or not starts or not beat:
        return 0.0
    cs = []
    for t in swaps:
        i = bisect.bisect_right(starts, t) - 1
        if i < 0:
            continue
        cs.append(((t - starts[i]) / beat) % 8)
    if not cs:
        return 0.0
    z = sum(complex(math.cos(2 * math.pi * c / 8), math.sin(2 * math.pi * c / 8)) for c in cs) / len(cs)
    if len(cs) * abs(z) ** 2 < PHASE_MIN_Z:
        return 0.0
    mean = (math.atan2(z.imag, z.real) / (2 * math.pi) * 8) % 8
    target = (PHASE_PASS_BEAT + delay / beat) % 8
    d = (mean - target + 4) % 8 - 4
    return max(-PHASE_MAX_SHIFT, min(PHASE_MAX_SHIFT, d))


PHASE_ROW_BEFORE = 1.0     # 行の頭は、その行の通過（CV の入れ替わりから遅れを引いた時刻）の少なくともこの拍数前
PHASE_ROW_AFTER = 1.5      # (0.5 だと img1884 で cbl が 1 つ落ちる） 行の頭は、前の行の通過の少なくともこの拍数後


def shift_row_starts(starts, beat, shift, swaps, delay=None):
    """行の頭を shift 拍遅らせた時刻。ただし通過がその行から出ないよう、各行の頭は
    ・その行の最初の通過の PHASE_ROW_BEFORE 拍前より後にならず、
    ・前の行の最後の通過の PHASE_ROW_AFTER 拍後より前にならない
    （技はその通過が入る行に属する。補正前の格子で各通過がどの行にあるかで決める）。通過 = 入れ替わりの時刻 − CV の遅れ"""
    if delay is None:
        delay = PHASE_CV_DELAY_SEC
    est = [t - delay for t in swaps]
    per = [[] for _ in starts]
    for t in est:
        i = bisect.bisect_right(starts, t + delay) - 1
        if i >= 0:
            per[i].append(t)
    new = []
    for k, s in enumerate(starts):
        v = s + (shift[k] if isinstance(shift, (list, tuple)) else shift) * beat
        if per[k]:
            v = min(v, min(per[k]) - PHASE_ROW_BEFORE * beat)
        if k > 0 and per[k - 1]:
            v = max(v, max(per[k - 1]) + PHASE_ROW_AFTER * beat)
        if per[k]:
            v = min(v, min(per[k]) - PHASE_ROW_BEFORE * beat)
        new.append(v)
    for k in range(1, len(new)):
        new[k] = max(new[k], new[k - 1] + 0.01)
    return new


PHASE_LOCAL = False        # 動画全体の位相が決まらないとき、行ごとに通過の位置で行の頭を補正する（phase_local_shifts）
PHASE_LOCAL_MAX = 2.0      # 局所補正の最大（拍）


def phase_local_shifts(starts, beat, swaps, delay=None):
    """行ごとの補正（拍）。その行の通過（入れ替わり − 遅れ）が行の頭から PHASE_PASS_BEAT 拍に来るように動かす量。
    1 行に通過が 2 つあれば 4 拍周期で円周平均（CBL×2 は 4 拍ずれて通る）。通過の無い行は前後の補正のある行から行番号で内挿
    （端は最寄りの値）。通過が 1 つも無ければ None"""
    if delay is None:
        delay = PHASE_CV_DELAY_SEC
    if not PHASE_LOCAL or not swaps or not starts or not beat:
        return None
    per = [[] for _ in starts]
    for t in swaps:
        i = bisect.bisect_right(starts, t) - 1
        if i >= 0:
            per[i].append((t - delay - starts[i]) / beat)
    raw = [None] * len(starts)
    for k, ps in enumerate(per):
        if not ps:
            continue
        per_len = 4.0 if len(ps) >= 2 else 8.0
        zc = sum(complex(math.cos(2 * math.pi * p / per_len), math.sin(2 * math.pi * p / per_len)) for p in ps) / len(ps)
        if abs(zc) < 1e-6:
            continue
        mean = (math.atan2(zc.imag, zc.real) / (2 * math.pi) * per_len) % per_len
        d = (mean - PHASE_PASS_BEAT + per_len / 2) % per_len - per_len / 2
        raw[k] = max(-PHASE_LOCAL_MAX, min(PHASE_LOCAL_MAX, d))
    known = [k for k, v in enumerate(raw) if v is not None]
    if not known:
        return None
    out = []
    for k in range(len(starts)):
        if raw[k] is not None:
            out.append(raw[k])
            continue
        lo = max((j for j in known if j < k), default=None)
        hi = min((j for j in known if j > k), default=None)
        if lo is None:
            out.append(raw[hi])
        elif hi is None:
            out.append(raw[lo])
        else:
            out.append(raw[lo] + (raw[hi] - raw[lo]) * (k - lo) / (hi - lo))
    return out


def swap_heads(fit, duration):
    """当てた格子の 8 カウントの頭の時刻（0 秒の手前 1 つから duration の後ろ 1 つまで）"""
    period, drift, span, head0 = fit["period"], fit["drift"], fit["span"], fit["head0"]
    end = max(duration or 0, span) + period

    def solve(k):
        # grid_cycles(t) = k + head0 を二分法で解く（単調増加の範囲で）
        a, b = -2 * period, end + 2 * period
        for _ in range(60):
            m = (a + b) / 2
            if grid_cycles(m, period, drift, span) < k + head0:
                a = m
            else:
                b = m
        return (a + b) / 2

    heads = []
    k = math.floor(grid_cycles(0, period, drift, span) - head0)
    while True:
        t = solve(k)
        if t > end:
            break
        if t > -period:
            heads.append(t)
        k += 1
    return heads


def nearest_head(heads, t):
    """t に最も近い 8 カウントの頭の番号"""
    i = bisect.bisect_left(heads, t)
    if i <= 0:
        return 0
    if i >= len(heads):
        return len(heads) - 1
    return i if heads[i] - t < t - heads[i - 1] else i - 1


def swap_cells(heads, swaps, swap_beat=SWAP_BEAT):
    """各 8 カウントに CV の入れ替わりがあるか。入れ替わりは頭から swap_beat 拍目に来る想定なので、
    そこから前後半周期（±4 拍）の入れ替わりをその 8 カウントのものとする"""
    has = [False] * len(heads)
    for s in swaps:
        for j in range(len(heads) - 1):
            b = (heads[j + 1] - heads[j]) / 8
            c = heads[j] + swap_beat * b
            if c - 4 * b <= s < c + 4 * b:
                has[j] = True
                break
    return has


AUDIO_ALIGN = True   # 音声の格子でも、行の割り当てを CV の入れ替わりに合わせる（位相は音のまま）


def audio_swap_cells(heads, swaps):
    """音声の格子（位相は音で決まっている）で、各 8 カウントに CV の入れ替わり（腰の交差）が入っているか。
    入れ替わりは入っている 8 カウント（頭〜次の頭）のもの。
    「6 拍目以降の入れ替わりは、次の 8 カウントに入れ替わりが無ければ次のもの」とする溢れの規則も試したが、
    正解表 6 本で cbl .894 → .848・img1884 .857 → .571 と悪くなったので入れていない（README 反映済み 16）"""
    n = len(heads)
    has = [False] * n
    for s in swaps:
        j = bisect.bisect_right(heads, s) - 1
        if 0 <= j < n - 1:
            has[j] = True
    return has


def align_to_swaps(moves, heads, swaps, swap_beat=SWAP_BEAT, has=None):
    """Claude の行（時刻順）を 8 カウントへ順番を保って割り当てる。各行はまず元の時刻の最寄りの頭が候補で、
    CBL 系の行が入れ替わりのある 8 カウントに、そうでない行が入れ替わりの無い 8 カウントに来るよう
    前後にずらしてよい（Claude の行の時刻が 1 行ぶんずれていることがあるため）。
    罰: ずらした分 × SWAP_SHIFT_WEIGHT、食い違い × SWAP_ALIGN_WEIGHT。同じ 8 カウントに 2 行 → まとめる"""
    n = len(heads)
    if has is None:
        has = swap_cells(heads, swaps, swap_beat)
    inf = float("inf")
    pref = [nearest_head(heads, m["start"]) for m in moves]
    span = [((heads[j + 1] - heads[j]) if j + 1 < n else (heads[j] - heads[j - 1])) for j in range(n)]

    def cost(i, j):
        shift = abs(heads[j] - moves[i]["start"]) / span[j] - abs(heads[pref[i]] - moves[i]["start"]) / span[pref[i]]
        miss = (moves[i].get("move") in CBL_MOVES) != has[j]
        return SWAP_SHIFT_WEIGHT * max(0.0, shift) + SWAP_ALIGN_WEIGHT * miss

    dp = [[inf] * n for _ in moves]
    back = [[-1] * n for _ in moves]
    for j in range(n):
        dp[0][j] = cost(0, j)
    for i in range(1, len(moves)):
        best, arg = inf, -1   # 前の行が j より前の頭のときの最小
        for j in range(n):
            # 前の行が同じ頭 j → 2 行をまとめる（Claude の行が 1 つ消えるので罰）
            same = dp[i - 1][j] + SWAP_MERGE_WEIGHT
            if best <= same and best < inf:
                dp[i][j], back[i][j] = best + cost(i, j), arg
            elif same < inf:
                dp[i][j], back[i][j] = same + cost(i, j), j
            if dp[i - 1][j] < best:
                best, arg = dp[i - 1][j], j
    j = min(range(n), key=lambda x: dp[-1][x])
    cells = [0] * len(moves)
    for i in range(len(moves) - 1, -1, -1):
        cells[i] = j
        j = back[i][j]
    return cells


# ---------------------------------------------------------------- 技名

_SHORT = [
    (r"クロス\s*ボディ\s*・?\s*リード", "CBL"),
    (r"リバース\s*[・\s]?\s*CBL", "逆CBL"),
    (r"\s*(→|⇒|・|から(の)?|からの|＋|\+)\s*", "＋"),
    (r"アウトサイドターン", "アウトサイド"),
    (r"男性の?", "男性"),
]


def short_name(raw, move):
    """全角14文字以内の技名。末尾の「?」は残す（アプリが「推定」バッジにする）"""
    name = raw.strip() if isinstance(raw, str) else ""
    q = bool(re.search(r"[?？]\s*$", name)) or "?" in name or "？" in name
    name = re.sub(r"[（(][^）)]*[）)]", "", name)
    name = name.replace("?", "").replace("？", "")
    name = re.sub(r"\s+", " ", name).strip(" ・＋")
    if len(name) > NAME_MAX:
        for pat, rep in _SHORT:
            name = re.sub(pat, rep, name)
        name = re.sub(r"＋+", "＋", name).strip("＋ ")
    if not name:
        name = DEFAULT_NAME.get(move, "技")
    elif len(name) > NAME_MAX:
        # 説明文になっている名前は、決まった技なら標準の名前、それ以外は頭だけ残す
        name = DEFAULT_NAME[move] if move in DEFAULT_NAME and move != "other" else name[:NAME_MAX - 1] + "…"
    return name + ("?" if q else "")


# ---------------------------------------------------------------- 回転

def round_half(x):
    return math.floor(x * 2 + 0.5) / 2


def cv_turns_near(summary, raw):
    """Claude の元の行（raw）の始まりの直後 CV_AGREE_SEC 秒以内に回り始めた、同じ人・同じ向きの CV のターンの回転数（最大）。無ければ None"""
    turn = raw.get("turn") if isinstance(raw.get("turn"), dict) else {}
    best = None
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "Turn" or e.get("by") != turn.get("by"):
            continue
        s = spin_summary(e)
        if s["dir"] and s["dir"] == turn.get("direction") and _num(s["turns"]) and _num(s["a"]) \
                and -0.3 <= s["a"] - raw["start"] <= CV_AGREE_SEC:
            best = max(best or 0, s["turns"])
    return best


def clean_turn(turn, mv, cv_turns=None):
    """回転数を ½ 刻みに丸め上限で抑える。戻り値 (turn, capped)。
    cv_turns: 同じターンを CV が数えた回転数。Claude の数以上なら、自信が低めでも MAX_ROT_STRONG まで認める"""
    if not isinstance(turn, dict):
        return None, False
    t = dict(turn)
    r = t.get("rotations")
    capped = False
    if _num(r):
        r = max(0.5, round_half(r))
        conf = mv.get("confidence")
        strong = mv.get("evidence") == "seen" and _num(conf) and conf >= STRONG_CONF
        agreed = _num(cv_turns) and cv_turns >= min(r, MAX_ROT_STRONG)
        cap = MAX_ROT_STRONG if strong or agreed else MAX_ROT
        if r > cap:
            r, capped = cap, True
        t["rotations"] = r
    return t, capped


# ---------------------------------------------------------------- 行のまとめ

def weight(mv):
    """まとめるとき主にする行の重み（ターン・パスがある・技らしい・画像で見えた）"""
    w = 0.0
    t = mv.get("turn")
    if isinstance(t, dict) and _num(t.get("rotations")) and t["rotations"] >= 1:
        w += 2
    if mv.get("passSide") in ("left", "right", "return"):
        w += 2
    if mv.get("move") not in LIGHT_MOVES:
        w += 1
    if mv.get("evidence") == "seen":
        w += 0.5
    c = mv.get("confidence")
    if _num(c):
        w += c
    return w


def merge_group(group):
    """同じ 8 カウントに寄った行を 1 行に"""
    if len(group) == 1:
        return dict(group[0])
    main = max(group, key=weight)
    out = dict(main)
    out["holdStart"] = next((g.get("holdStart") for g in group if g.get("holdStart")), main.get("holdStart"))
    out["holdEnd"] = next((g.get("holdEnd") for g in reversed(group) if g.get("holdEnd")), main.get("holdEnd"))
    if not out.get("turn"):
        out["turn"] = next((g["turn"] for g in group if g.get("turn")), None)
    if not out.get("passSide"):
        out["passSide"] = next((g["passSide"] for g in group if g.get("passSide")), None)
    # 女性のターンが主の行にまとめた男のターンは leaderTurn に残す（1 行に書けるターンは 1 つ）
    if (out.get("turn") or {}).get("by") in ("follower", "both") and not out.get("leaderTurn"):
        lt = next((g["turn"] for g in group if g is not main and isinstance(g.get("turn"), dict)
                   and g["turn"].get("by") == "leader"), None)
        if lt:
            out["leaderTurn"] = {"direction": lt.get("direction"), "rotations": lt.get("rotations")}
    heavy = [g for g in group if g.get("move") not in LIGHT_MOVES]
    if len({g.get("move") for g in heavy}) > 1:
        # 別々の技が同じ 1×8 に入った = どちらかの時刻・種類が怪しい
        confs = [g.get("confidence") for g in group if _num(g.get("confidence"))]
        out["confidence"] = min(confs + [0.5])
    if any(g.get("evidence") == "inferred" for g in group) and main.get("evidence") != "seen":
        out["evidence"] = "inferred"
    out["mergedFrom"] = [g.get("name") or g.get("move") for g in group if g is not main]
    return out


# ---------------------------------------------------------------- 回る向き・手・インサイド/アウトサイド
#
# 向きの決まり（アプリの凡例・runner-prompt・analyze_pair.spin_hint と同じ）:
#   右回り = 回る人自身の右へ回る = 真上から見て時計回り。左回り = 自分の左へ = 反時計回り。
#   analyze_pair の spin（R/L）も「上から見て時計回り = R」で数えている（正面→右向き→背中 なら左回り）。
# 女性のターンのインサイド/アウトサイドは回る向きだけで決める（つなぎ手に関係なく）:
#   左回り（反時計回り）= インサイド・右回り（時計回り）= アウトサイド。
#   サルサの主流（Dance Dojo）は「Right to left parallel」「握手」でも右回りを Outside Turn、交差持ちの左回り
#   （Butterfly）も Inside Turn の変化形と呼ぶ。腕の通り道で呼ぶ流儀（Wikipedia の Direction of movement・
#   スウィング・バチャータ）は持ち手が変わると呼び名が逆になるが少数派（docs/salsa-knowledge/on2-timing-and-terms.md §3）。
#   流派で呼び名が揺れるので、本文は左回り/右回りを主に書き、インサイド/アウトサイドはラベルとして添える。
#   （c48a154・fd85662 では女性が左手でつなぐと逆にしていたが、この決まりに戻した）

DIR_SHORT = {"right": "右回り", "left": "左回り"}
DIR_LONG = {"right": "右回り（時計回り）", "left": "左回り（反時計回り）"}
KIND_WORD = {"inside": "インサイド", "outside": "アウトサイド"}
HAND_WORD = {"L": "左手", "R": "右手"}


def follower_hand(hold):
    """つないでいる女性の手（R/L）。両手・クローズド・離している・不明は None"""
    if hold in ("LR", "RR"):
        return "R"
    if hold in ("RL", "LL"):
        return "L"
    return None


def leader_hand(hold):
    """つないでいる男性の手（L/R）。両手・クローズド・離している・不明は None"""
    if hold in ("LR", "LL"):
        return "L"
    if hold in ("RR", "RL"):
        return "R"
    return None


def turn_hold(mv):
    """ターンのときのつなぎ。片手でつないでいる方（技の初め → 終わりの順）。
    どちらも分からなければ、男が上げた手から推した普通のつなぎ（inferredHold。infer_hold を参照）"""
    for h in (mv.get("holdStart"), mv.get("holdEnd"), mv.get("inferredHold")):
        if follower_hand(h):
            return h
    return None


def turn_kind(turn, hold=None):
    """女性のターンのインサイド/アウトサイド（上の決まり: 左回り = インサイド・右回り = アウトサイド）。
    hold は使わない（つなぎ手で呼び名を変えない。引数は呼び出し側の互換のため残す）。向きが分からなければ None"""
    if not isinstance(turn, dict) or turn.get("by") not in ("follower", "both"):
        return None
    d = turn.get("direction")
    if d not in DIR_SHORT:
        return None
    return "inside" if d == "left" else "outside"


def rot_text(n):
    """回転数（½ 刻み）: 1 → 「1回」、1.5 → 「1½回」"""
    if not _num(n) or n <= 0:
        return ""
    h = round_half(n)
    whole = int(h)
    frac = "½" if h - whole >= 0.5 else ""
    return f"{whole if whole else ''}{frac}回"


def turn_text(turn, default_dir=None, kind=None):
    """カードの本文に書く回り方。向きを主に、インサイド/アウトサイドは後ろに添える。
    例: 「左回り1½回（インサイド）」「右回り（時計回り）2回」"""
    if not isinstance(turn, dict):
        return ""
    d = turn.get("direction") or default_dir
    n = rot_text(turn.get("rotations"))
    if kind in KIND_WORD and d in DIR_SHORT:
        return f"{DIR_SHORT[d]}{n}（{KIND_WORD[kind]}）"
    return f"{DIR_LONG.get(d, '')}{n}" or "回る"


def rot_suffix(n):
    """技名の回転数（1回は付けない）: 2 → 「×2」、1.5 → 「×1½」"""
    if not _num(n) or n <= 1:
        return ""
    h = round_half(n)
    whole = int(h)
    return f"×{whole}{'½' if h - whole >= 0.5 else ''}"


def turn_name(mv):
    """回る技の名前（インサイド/アウトサイドを主に）。決まった形にできなければ None（元の名前のまま）"""
    move, turn = mv.get("move"), mv.get("turn")
    if not isinstance(turn, dict):
        return None
    d = turn.get("direction")
    suffix = rot_suffix(turn.get("rotations"))
    if move == "leader_turn" or turn.get("by") == "leader":
        return f"男 {DIR_SHORT[d]}{suffix}" if move == "leader_turn" and d in DIR_SHORT else None
    kind = turn.get("kind")
    if move in IN_PLACE_TURNS:
        # その場のターンは向きで呼ぶ（「左回りターン」）。インサイド/アウトサイドは CBL＋ターンの名前に使い、
        # その場のターンでは回転の欄にラベルとして添えるだけ（on2-timing-and-terms.md §8-6・§8-7）
        return f"{DIR_SHORT[d]}ターン{suffix}" if d in DIR_SHORT else None
    if move in ("cbl_inside_turn", "cbl_outside_turn"):
        if kind:
            return f"CBL＋{KIND_WORD[kind]}{suffix}"
        return f"CBL＋女{DIR_SHORT[d]}{suffix}?" if d in DIR_SHORT else None
    return None


# ---------------------------------------------------------------- カウントごとの動き

def swap_steps(steps):
    """1-2-3 / 5-6-7 の 2 行の steps を、5 から数える行（5-6-7 が前半・1-2-3 が後半）の並びにする。
    前半に来る 5-6-7 の文は、その技へ入る動き（向き直り・前へ）として読める。2 行でなければそのまま"""
    if not (isinstance(steps, list) and len(steps) == 2):
        return steps
    a, b = steps
    if a.get("count") == "1-2-3" and b.get("count") == "5-6-7":
        return [b, a]
    return steps


def template_steps_from5(mv, timing):
    """行が 5 から始まるとき（5-6-7-8-1-2-3-4）の steps。前半 = 5-6-7（その技の準備・入り）、後半 = 1-2-3（技の本体）"""
    if timing != "on1":
        return template_steps_on2(mv, from5=True)
    return swap_steps(template_steps(mv, timing))


def template_steps(mv, timing):
    """技の種類から決まる、男女のカウントごとの動き。On1 以外（on2・unclear・無し）は On2 の言い方"""
    if timing != "on1":
        return template_steps_on2(mv)
    move = mv.get("move")
    turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else None
    who = (turn or {}).get("by")
    kind = (turn or {}).get("kind")
    ftxt = turn_text(turn, kind=kind) if who in ("follower", "both") else ""
    pass_side = mv.get("passSide")
    side = "右" if pass_side == "right" else "左"
    a, b = "1-2-3", "5-6-7"
    if move == "basic":
        rows = [(a, "前へ", "後ろへ"), (b, "後ろへ", "前へ")]
    elif move == "cbl":
        rows = [(a, "3で左へ開く", "前へ"), (b, "向きを戻す", f"男の{side}を通る")]
    elif move in ("cbl_inside_turn", "inside_turn"):
        rows = [(a, "左へ開き手を上げる", "前へ"), (b, "頭上で回す", f"通りながら{turn_text(turn, 'left', kind) or '左回り'}")]
    elif move in ("cbl_outside_turn", "outside_turn"):
        rows = [(a, "左へ開く", "前へ"), (b, "手を外へ回す", f"通りながら{turn_text(turn, 'right', kind) or '右回り'}")]
    elif move == "reverse_cbl":
        rows = [(a, "3で右へ開く", "前へ"), (b, "向きを戻す", f"男の右を通る{('・' + ftxt) if ftxt else ''}")]
    elif move in ("right_turn", "left_turn"):
        d = "right" if move == "right_turn" else "left"
        rows = [(a, "手を上げる", "前へ"), (b, "頭上で回す", turn_text(turn, d, kind) or DIR_LONG[d])]
    elif move == "leader_turn":
        rows = [(a, f"自分で{turn_text(turn) or '回る'}", "その場"), (b, "向き直る", "前へ")]
    elif move == "copa":
        rows = [(a, "左へ開く", "男の前へ出る"), (b, "引き戻す", "半回転して戻る")]
    elif move == "hand_change":
        rows = [(a, "手を持ち替える", "ベーシック"), (b, "ベーシック", "ベーシック")]
    elif move == "shine":
        rows = [("1-8", "手を離して各自", "手を離して各自")]
    elif move == "wrap":
        rows = [(a, "手を上げる", "左回りで巻かれる"), (b, "腕で包む", "男の横に並ぶ")]
    elif move == "hammerlock":
        rows = [(a, "手を上げる", "回る"), (b, "背中で手を止める", "片手が背中に")]
    elif move == "shadow":
        rows = [(a, "女の後ろへ", "前へ"), (b, "同じ向きで踊る", "同じ向き")]
    elif move == "dip":
        rows = [(a, "支える", "後ろへ倒れる"), (b, "起こす", "戻る")]
    else:
        if not ftxt and not (turn and who == "leader"):
            return []
        rows = [(b, "手でリード" if ftxt else f"自分で{turn_text(turn)}", ftxt or "その場")]
    return [{"count": c, "leader": l, "follower": f} for c, l, f in rows]


def template_steps_on2(mv, from5=False):
    """On2（Eddie Torres 式。踏むのは 1-2-3 / 5-6-7、ブレイクは 2 と 6）の言い方。
    docs/salsa-knowledge/on2-timing-and-terms.md §2.2・§4・§8 に合わせる:
    - ベーシック: 男は 2 で右足を後ろ・6 で左足を前、女はその逆（2 で左足を前・6 で右足を後ろ）
    - CBL 系: 男は前の 8 カウントの 6 で前へブレイクして 7〜1 で左へ約 90° 開く（行の頭 = 1 で開き切る）。
      女は 1〜3 で横断し 2 で男の横を通る（「7-1で開く」の 7 は前の 8 カウントの 7）。素の CBL は 3 前後で ½ 回って線に戻り、5 で着地。
      ターン付き（インサイド/アウトサイド）は 2 で回り始め 2-3-(4)-5 で 1½、5 で着地
    - その場の右回り（スポット）: 前の 8 カウントの 5-6-7 でプレップし、1（早ければ 8）から回る。1-2-3
    - その場の左回り: 2 から回る（2-3）、5 で着地
    - コパ: 2 で男の前へ入り 3 で背中を見せて止まり、4 で出口、5 で元の側へ戻る
    - 男自身の回転は男の前半（On2 では 5-6-7）
    リードする手（男の左手/右手）・女が男のどちら側を抜けるか・回る向き（左回り/右回りを主に、インサイド/アウトサイドを
    添える）を欄の値から書く。分からない要素は書かない（「手を上げる」等）"""
    move = mv.get("move")
    turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else None
    who = (turn or {}).get("by")
    kind = (turn or {}).get("kind")
    ftxt = turn_text(turn, kind=kind) if who in ("follower", "both") else ""
    hand = HAND_WORD.get(mv.get("leadHand"), "手")
    ps = SIDE_WORD.get(mv.get("passSide"))
    via = f"男の{ps}側を通り" if ps else "男の横を通り"
    a, b = "1-2-3", "5-6-7"
    over = None   # from5 のとき、入れ替えるだけでは足りない行の書き直し [(前半 5-6-7), (後半 1-2-3)]
    if move == "basic":
        rows = [(a, "2で右足を後ろへ", "2で左足を前へ"), (b, "6で左足を前へ", "6で右足を後ろへ")]
    elif move == "cbl":
        rows = [(a, f"7-1で左へ開き{hand}で送る", f"2で{via}3で½回る"),
                (b, "5で向き直り6で前へ", "5で着地し6で後ろへ")]
        over = [(b, "5で向き直り6で前へ・7で左へ開き始める", "5で着地し6で後ろへ"),
                (a, f"1で開き切り{hand}で送る", f"2で{via}3で½回る")]
    elif move in ("cbl_inside_turn", "cbl_outside_turn"):
        d = "left" if move == "cbl_inside_turn" else "right"
        lead = f"{hand}を頭上へ上げ内へ回す" if d == "left" else f"{hand}を外へ振り出し頭上で回す"
        rows = [(a, f"7-1で左へ開き{lead}", f"2で{via}{turn_text(turn, d, kind)}"),
                (b, "5で向き直り6で前へ", "3-(4)-5で回り切り5で着地・6で後ろへ")]
        over = [(b, "5で向き直り6で前へ・7で左へ開き始める", "5で着地し6で後ろへ"),
                (a, f"1で開き切り{lead}", f"2で{via}{turn_text(turn, d, kind)}（3-(4)-5で回り切り5で着地）")]
    elif move == "reverse_cbl":
        rows = [(a, f"7-1で右へ開き{hand}で送る", f"2で{via}" + (f"{ftxt}" if ftxt else "3で½回る")),
                (b, "5で向き直り6で前へ", "5で着地し6で後ろへ")]
        over = [(b, "5で向き直り6で前へ・7で右へ開き始める", "5で着地し6で後ろへ"),
                (a, f"1で開き切り{hand}で送る", f"2で{via}" + (f"{ftxt}" if ftxt else "3で½回る"))]
    elif move in IN_PLACE_TURNS:
        d = (turn or {}).get("direction")
        if d not in DIR_SHORT:
            d = "right" if move in ("right_turn", "outside_turn") else "left"
        txt = turn_text(turn, d, kind)
        if d == "right":
            # スポットの右回り: プレップは前の 8 カウントの 5-6-7（手が 6 で下・7 で上・1 で頂点）、1 から回る
            rows = [(a, f"{hand}を頭上で回す（前の5-6-7で準備）", f"1から{txt}・3で正対"),
                    (b, "6で前へ", "6で後ろへ")]
            over = [(b, f"6で{hand}を下げ7で上げる（準備）", "6で後ろへ"),
                    (a, f"1で{hand}が頂点・頭上で回す", f"1から{txt}・3で正対")]
        else:
            rows = [(a, f"2で下がり{hand}を上げ内へ回す", f"2から{txt}"),
                    (b, "6で前へ", "5で着地し6で後ろへ")]
    elif move == "leader_turn":
        rows = [(a, "2で後ろへ", "2で前へ"), (b, f"5-6-7で自分で{turn_text(turn) or '回る'}", "6で後ろへ")]
    elif move == "copa":
        rows = [(a, f"7-1で左へ開き{hand}で引き込む", "2で男の前へ入り3で背を向けて止まる"),
                (b, f"{hand}で引き戻す", "5で½回って元の側へ戻る")]
    elif move == "hand_change":
        rows = [(a, "手を持ち替える", "2で前へ"), (b, "6で前へ", "6で後ろへ")]
    elif move == "shine":
        rows = [("1-8", "手を離して各自", "手を離して各自")]
    elif move == "wrap":
        rows = [(a, f"{hand}を上げ内へ巻き込む", "2-3で左回りで巻かれる"), (b, "腕で包む", "男の横に並ぶ")]
    elif move == "hammerlock":
        rows = [(a, f"{hand}を腰の高さで回す", "1から回り手が背中へ"), (b, "背中で手を止める", "6で後ろへ")]
    elif move == "shadow":
        rows = [(a, "女の後ろへ", "2で前へ"), (b, "同じ向きで踊る", "同じ向き")]
    elif move == "dip":
        rows = [(a, "支える", "後ろへ倒れる"), (b, "起こす", "戻る")]
    else:
        if not ftxt and not (turn and who == "leader"):
            return []
        if ftxt:
            rows = [(a, f"{hand}でリード", f"2から{ftxt}")]
        else:
            rows = [(b, f"5-6-7で自分で{turn_text(turn)}", "その場")]
    if from5 and len(rows) == 2:
        rows = over or [rows[1], rows[0]]
    return [{"count": c, "leader": l, "follower": f} for c, l, f in rows]


# ---------------------------------------------------------------- 立ち位置（tracks.json）とパスの整合

SIDE_START_BEATS = 0.0    # 行の始まりの立ち位置: 頭（カウント 1、女が通る 2 の手前）までに最後に確かめた側
SIDE_END_BEATS = -2.5     # 行の終わりの立ち位置: 次の行の頭からこの拍数（負 = 手前）以降に最初に確かめた側
# （カウント 6½ 以降 = 5 で着地して 6 で後ろへブレイクした後）
# 正解表（1230b3d5・ジョブ 581ef6a2、SWAP_BEAT 4.0）で開始 -2〜1.5 拍・終了 -3.5〜0.5 拍を振り、開始 -1〜0.5・
# 終了 -2.5〜0.5 が行の一致 0.897・入れ替わりの再現率 0.935 で最良。On2 で意味の通る 0 / -2.5 にした
# （以前の「5 で通る」格子では 1.0 / -0.5 が最良だった）
# 行ごとの局所位相（swapAt を 5 拍目に寄せてカウントを付け直す）は試して入れていない（1230b3d5・581ef6a2、
# 以下は以前の「5 で通る」格子での記録）:
# swapAt（CV の入れ替わりの 0.6 秒以内）の元の CV 時刻は正解の通過から -1.0〜+1.7 秒（最大 5 拍）ばらつき、
# 遅れる側に寄るので、CBL 系の行の swapAt のカウントは 6〜8 に
# 偏り（46 件中 27 件）、正解の通過（平均 5.2）とは合わない。両向きに寄せると正解の通過が 5±1 に入る割合が
# 0.58→0.30 に落ちる。早すぎる（3 以下）ときだけ寄せると 4 行しか動かず 0.58→0.60 で、行の頭が 4 拍目になる。
# 0:01.76 の行が 2〜4 拍遅れて見えるのは、全体の周期が正解より 0.6% 短い（正解だけで当てると 2.593 秒 / 今 2.577 秒）
# ため冒頭の行の頭が遅れ（正解の通過が 0〜20 秒で平均 3.9 拍目、140 秒以降で 7.1 拍目）、さらに冒頭の
# 入れ替わり 2 回（0.3・2.5 秒、間隔 6.8 拍）が 8 カウントに乗らないため
CROSS_CV_SEC = 0.6        # 入れ替わりは、CV の CBL イベントがこの秒数以内にあるものだけ数える（下の説明）
# tracks.json の左右だけで数えると、密着（ラップ・ハグ）中の腰の重なりで入れ替わりが出る（1230b3d5 の 1:28〜1:32 で
# 4 回。正解表には無い）。CV の CBL 検出は前後の離れ具合も見ているので、それと重なるものだけを入れ替わりとする


def move_sides(moves, runs, crosses, beat, duration, cv_swaps=()):
    """各行の開始・終了で女性が画面の左右どちらにいたか（tracks.json の主ペアの腰の位置）。
    開始は 1 拍目までに最後に確かめた側、終了は 6½ 拍目以降に最初に確かめた側（On2 なら 2 で通って
    5 で着地するので、通過の途中を読まない）。swapAt はその行の中で左右が入れ替わった時刻
    （CV の CBL イベントと重なるものだけ）"""
    confirmed = [c for c in crosses if any(abs(s - c["t"]) <= CROSS_CV_SEC for s in cv_swaps)]
    out = []
    for k, mv in enumerate(moves):
        t0 = mv["start"]
        t1 = moves[k + 1]["start"] if k + 1 < len(moves) else min(duration, t0 + mv["counts"] * beat)
        s0 = pair_sides.side_before(runs, t0 + SIDE_START_BEATS * beat, max_dist=4 * beat)
        s1 = pair_sides.side_after(runs, t1 + SIDE_END_BEATS * beat, max_dist=4 * beat)
        swaps = [c["t"] for c in confirmed if t0 <= c["t"] < t1]
        out.append({"followerStart": s0, "followerEnd": s1, "swapAt": swaps})
    return out


def cv_pass_side(summary, t0, t1):
    """行の中の CV の CBL イベントの pass.side（男性の体から見て女性が通った側）。無ければ None"""
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "CBL" or not _num(e.get("t")):
            continue
        if t0 - 0.5 <= cross_t(e) < t1:
            side =(e.get("pass") or {}).get("side")
            if side in ("left", "right"):
                return side
    return None


# 冒頭の手の推定（summary.handLeadIn。jobWorker 等が digest と同じ計算で measurements.json に書き足す）。
# 動画の頭が重なり・隠れで手が読めないとき、続く 8 秒の重なっていない読みの最長の組を、離す動きが見えるまで同じ手とみなす。
# 行が冒頭の区間（0〜handLeadIn.to）に収まり、その行の hold が「読めない」か「当てにならないとされた CV の読み」
# （handLeadIn.conflicts）のときだけ、推定の手に置き換える。持ち替えの行・区間の外の行・値が無い経路は触らない
LEAD_IN_HOLD = os.environ.get("MOTION_LAB_LEAD_IN_HOLD", "1") != "0"
LEAD_IN_SKIP_MOVES = {"hand_change"}
# Turn と hold の CV イベントを行に当てる窓を、内部の格子の窓でなく最終の行頭（実時刻）の窓にする（評価用の切り替え）
FINAL_WINDOW = os.environ.get("MOTION_LAB_FINAL_WINDOW", "1") != "0"


def apply_lead_in_hold(mv, summary, t0, t1):
    """冒頭の行の hold を handLeadIn で置き換える。置き換えたら True（holdEstimated / holdLeadIn を付ける）"""
    li = summary.get("handLeadIn") if isinstance(summary, dict) else None
    if not LEAD_IN_HOLD or not isinstance(li, dict) or mv.get("move") in LEAD_IN_SKIP_MOVES:
        return False
    hand, end = li.get("hand"), li.get("to")
    if not (isinstance(hand, str) and len(hand) == 3 and _num(end)) or t0 < (li.get("from") or 0.0) - 1e-6 or t0 > end:
        return False
    lead = hand[0] + hand[2]
    if li.get("split"):
        return False   # 読みが割れている（次点が 3 割以上）推定は上書きに使わない（digest では「?」付きの手がかりのまま）
    bad = {str(c.get("hand", "")).replace("-", "") for c in (li.get("conflicts") or []) if isinstance(c, dict)}
    # 「読めない」(None) を埋めるのは、読めない冒頭の区間（最初に読めた時刻まで）に掛かる行だけ
    fe = (li.get("firstEvidence") or {}).get("t")
    unreadable_row = _num(fe) and t0 < fe
    changed = False
    for key in ("holdStart", "holdEnd"):
        if key == "holdEnd" and t1 > end:
            continue   # 行の終わりが根拠（採った手の最後の読み）の先なら、holdEnd は推定しない（その先で手を離しているかもしれない）
        v = mv.get(key)
        if (v in (None, "", "none") and unreadable_row) or (v in bad and v != lead):
            if v != lead:
                mv[key] = lead
                changed = True
    if changed:
        mv["holdEstimated"] = True
        mv["holdLeadIn"] = {"hand": lead, "to": end}
    return changed


def cv_lead_hand(summary, t0, t1):
    """行の中の CV の CBL イベントで男性が頭上に上げた手（L/R）。無ければ None"""
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "CBL" or not _num(e.get("t")):
            continue
        if t0 - 0.5 <= cross_t(e) < t1:
            hr =e.get("handRaise") or {}
            if hr.get("raised") and hr.get("hand") in ("L", "R"):
                return hr["hand"]
    return None


CV_HOLD = {   # analyze_pair の hold（日本語）→ routine の語彙（男の手が先）
    "リーダー左手×フォロワー右手": "LR", "リーダー右手×フォロワー右手": "RR",
    "リーダー右手×フォロワー左手": "RL", "リーダー左手×フォロワー左手": "LL",
}
STANDARD_HOLD = {"L": "LR", "R": "RL"}   # 男が上げた手 → 普通のつなぎ（男の左手×女の右手 / 男の右手×女の左手）
NON_STANDARD_HOLDS = {"RR", "LL", "cross", "cross_R", "cross_L", "twist"}   # 同じ側の手どうし（右手×右手・左手×左手）とクロス


def cv_holds(summary, t0, t1):
    """行の中で CV が見たつなぎ（events の hold と holdTimeline。routine の語彙）の集合"""
    s = summary or {}
    out = set()
    for e in s.get("events") or []:
        if isinstance(e, dict) and _num(e.get("t")) and t0 - 0.5 <= e["t"] < t1 and e.get("hold") in CV_HOLD:
            out.add(CV_HOLD[e["hold"]])
    for h in s.get("holdTimeline") or []:
        if isinstance(h, dict) and _num(h.get("from")) and _num(h.get("to")) and h["to"] > t0 and h["from"] < t1 \
                and h.get("hold") in CV_HOLD:
            out.add(CV_HOLD[h["hold"]])
    return out


def infer_hold(mv, summary, t0, t1, h0=None, h1=None):
    """女性のターンで、つないだ手がデータに無いとき、男が頭上に上げた手（CV）から普通のつなぎを推す（決定的）:
    男の左手が上がっていれば女の右手（LR）、右手なら女の左手（RL）。行の欄・CV のどちらかに同じ側の手どうし
    （RR・LL）やクロスが見えていれば推さない。離している（none）と書かれた行も推さない。
    推したら inferredHold と holdSource="inferred" を付ける。holdStart/holdEnd（見えたつなぎ）は書き換えない
    （振付シートの「つなぎ」欄に推したものを見えたように出さない。インサイド/アウトサイドは turn.kind で出る）。
    推しただけでは「?」を付けない。
    戻り値は推したつなぎ（推さなければ None）。
    581ef6a2 の 0:01.76: 手は両方不明・CV の CBL で男の左手が上がり、CV の回転は左 → 女の右手で左回り = インサイド"""
    turn = mv.get("turn")
    if not isinstance(turn, dict) or turn.get("by") not in ("follower", "both") or turn_hold(mv):
        return None
    holds = {mv.get("holdStart"), mv.get("holdEnd")}
    if "none" in holds or holds & NON_STANDARD_HOLDS or cv_holds(summary, t0 if h0 is None else h0, t1 if h1 is None else h1) & NON_STANDARD_HOLDS:
        return None
    h = STANDARD_HOLD.get(cv_lead_hand(summary, t0, t1))
    if h is None:
        return None
    mv["inferredHold"] = h
    mv["holdSource"] = "inferred"
    return h


def cv_spin(summary, t0, t1, by="follower", beat=None):
    """行の中で回り始めた CV のターンの、最初のはっきりした回転（1 回転以上続いた向き）: (direction, turns) か None。
    analyze_pair が全フレームで数え直した spin.runs（向きは上から見て時計回り = right。人手校正で女性のターンの
    向きは 8 件中 7 件正しい）"""
    if TURN_PICK != "first":
        info = cv_turn_pick(summary, t0, t1, beat, by)
        if info and info["dir"] in DIR_SHORT and _num(info["turns"]) and info["turns"] >= 1:
            return info["dir"], info["turns"]
        return None
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "Turn" or e.get("by") != by:
            continue
        sp = e.get("spin") or {}
        a = sp.get("from", e.get("t"))
        if not _num(a) or not (t0 - 0.3 <= a < t1):
            continue
        for r in sp.get("runs") or []:
            if r.get("dir") in DIR_SHORT and _num(r.get("turns")) and r["turns"] >= 1:
                return r["dir"], r["turns"]
    return None


# 回転数の事前分布（技ごとの普通の回数。先頭ほど普通。docs/salsa-knowledge/on2-timing-and-terms.md §5・§8-4）:
# CBL ½、CBL＋インサイド/アウトサイド 1½（ダブルは 2½）、その場のターン 1（ダブル 2）、男のターン 1（2）
ROT_PRIOR = {
    "cbl": (0.5,),
    "cbl_inside_turn": (1.5, 2.5), "cbl_outside_turn": (1.5, 2.5),
    "reverse_cbl": (0.5, 1.5, 2.5),
    "right_turn": (1.0, 2.0), "left_turn": (1.0, 2.0), "inside_turn": (1.0, 2.0), "outside_turn": (1.0, 2.0),
    "leader_turn": (1.0, 2.0),
}

# 行に CV のターンを当てる規則・行の境目の直し（docs/salsa-knowledge/README.md 反映済み 25。値は正解表 6 本の
# eval_routine_set で決めた。既定値が採用値、もう一方の値は比べた従来の動き）
TURN_PICK = "best"          # best = 向きがあって一番多く回ったターン / first = 行で最初に回り始めたターン（従来）
TURN_SPILL_BEATS = 6.0      # 頭からこの拍数以降（カウント 7〜8）に回り始めたターンは次の行のもの。None = 行の中なら全部
                            # （5.5〜6.5 で同じ。7.0 では 2fda2815 10.65 の右 2½ が前の CBL＋インサイドの向きを右に変える）
TURN_DOMINANCE = 0.0        # 向きの混ざった spin.runs でも、一番多い向きが逆向きのこの倍以上ならその向き。0 = 混ざれば無し
                            # （2.0 は spinCoarse の無い古いイベントで screenrec 16.3 の右 4 を拾うが、人手で確かめた
                            # 581ef6a2 0:01.76「左 1 → 右 3」（正解は左）を右にする。比が 2.3 と 3.0 で分けられないので入れない）
MIXED_FIRST_RUN = False     # 向きの混ざった spin.runs は最初のはっきりした回転の向き（従来の cv_spin）
TURN_DIR_SOURCE = "coarse"  # coarse = 10fps の反転列（spinCoarse）で向きが決まればそちら / dense = 全フレームの spin だけ
COARSE_TURNS_MAX = True     # 向きを 10fps で決め直したとき、数は全フレーム（その向きの合計）と 10fps の多い方
TURN_ANCHOR = "from"        # ターンの始まり: from = spin.from（無ければ t）/ t = 検出の時刻 / min = 早い方
FILL_CBL_TURN = True        # ターンの無い CBL の行に女性の CV のターンがあれば CBL＋ターンにする
EARLY_SWAP_BEATS = 1.0      # 前の行が CBL 系のとき、行の頭からこの拍数以内（カウント 2 より前）の入れ替わりは前の行のもの。
                            # CV の交差は女性の通過（2）より遅れて出るので、2 より前の交差はこの行の通過ではない（None = しない）
GHOST_CBL_BACK = True       # 入れ替わりの無い CBL 系の行の直前の行に入れ替わりがあれば、CBL を前の行へ移す
TURN_HEAD_PULL_BEATS = 2.0  # 女性のターンのある行の頭より前この拍数以内に CV の女性のターンが始まり、前の行にターンが無ければ、
                            # 行の頭をそのターンの始まりの拍まで前へ戻す（ターンが前の行に入るのを防ぐ。None = しない）
TURN_HEAD_MIN_BEATS = 4.0   # 戻した後も前の行にこの拍数は残す

MIN_BEATS_PER_ROT = 1.0    # 多回転でも 1 回転に最低 1 拍（シングルは ≈ 2 拍）。これより多い回転は採らない
TURN_WINDOW_BEATS = 4.0     # CV の回転区間が無いときに回転に使える拍（半分の 8 カウント。On2 の 2-3-(4)-5 等）


def coarse_runs(seq):
    """10fps の反転列（spinCoarse.seq、"LLRRR"）を向きの run にまとめる（analyze_pair._spin_runs と同じ規則:
    長い run の隣の単発の逆向きはノイズとして消す）。[{"dir", "turns"}]"""
    runs = []
    for ch in seq or "":
        if ch not in "LR":
            continue
        if runs and runs[-1][0] == ch:
            runs[-1][1] += 1
        else:
            runs.append([ch, 1])
    changed = True
    while changed and len(runs) > 1:
        changed = False
        for i, (ch, n) in enumerate(runs):
            if n != 1:
                continue
            if max(runs[j][1] for j in (i - 1, i + 1) if 0 <= j < len(runs)) >= 2:
                del runs[i]
                merged = []
                for r in runs:
                    if merged and merged[-1][0] == r[0]:
                        merged[-1][1] += r[1]
                    else:
                        merged.append(list(r))
                runs = merged
                changed = True
                break
    return [{"dir": "right" if ch == "R" else "left", "turns": n / 2} for ch, n in runs]


def spin_summary(e):
    """CV のターン 1 件の向きと回転数: {"dir", "turns", "dur", "a"}。
    向きは全フレームの spin.runs で一番多く回った向き（逆向きの合計の TURN_DOMINANCE 倍以上のときだけ。
    0 なら全部の run が同じ向きのときだけ = 従来）。TURN_DIR_SOURCE="coarse" なら、10fps の反転列（spinCoarse）で
    向きが決まるときはそちらを使う（全フレームの取り直しは 21〜23 で直した向きを上書きすることがある。README 25）"""
    sp = e.get("spin") or {}
    a, b = sp.get("from", e.get("t")), sp.get("to")
    runs = [r for r in sp.get("runs") or [] if r.get("dir") in DIR_SHORT and _num(r.get("turns"))]
    tot = {}
    for r in runs:
        tot[r["dir"]] = tot.get(r["dir"], 0.0) + r["turns"]
    d, n = None, None
    if len(tot) == 1:
        d, n = next(iter(tot.items()))
    elif len(tot) == 2 and TURN_DOMINANCE > 0:
        (d1, n1), (d2, n2) = sorted(tot.items(), key=lambda x: -x[1])
        if n1 >= TURN_DOMINANCE * n2:
            d, n = d1, n1
    elif len(tot) == 2 and MIXED_FIRST_RUN:
        # 向きが混ざっていれば最初のはっきりした回転（1 回転以上続いた run）。従来の cv_spin と同じ
        first = next((r for r in runs if r["turns"] >= 1), None)
        if first:
            d, n = first["dir"], first["turns"]
    if TURN_DIR_SOURCE == "coarse":
        # 10fps の反転列: 全フレームで取り直したジョブは spinCoarse、取り直していなければ spin そのもの
        coarse = e.get("spinCoarse") or (sp if sp.get("source") != "fullFrames" else None) or {}
        cr = coarse_runs(coarse.get("seq"))
        ctot = {}
        for r in cr:
            ctot[r["dir"]] = ctot.get(r["dir"], 0.0) + r["turns"]
        if ctot:
            cd = max(ctot, key=lambda k: ctot[k])
            if len(ctot) == 1 or ctot[cd] > min(ctot.values()):
                if cd != d:
                    # 向きは 10fps、数は全フレームのその向きの合計（無ければ 10fps の数）
                    n = max(tot.get(cd) or 0.0, ctot[cd]) if COARSE_TURNS_MAX else (tot.get(cd) or ctot[cd])
                d = cd
    if TURN_ANCHOR == "t" or not _num(a):
        anchor = e.get("t")
    elif TURN_ANCHOR == "min":
        anchor = min(a, e["t"]) if _num(e.get("t")) else a
    else:
        anchor = a
    return {"dir": d, "turns": n, "dur": (b - sp["from"]) if _num(b) and _num(sp.get("from")) and b > sp["from"] else None,
            "a": anchor}


def turn_window(t0, t1, beat):
    """行に属する CV のターンの、始まりの時刻の範囲。TURN_SPILL_BEATS 拍目以降に回り始めたターンは次の行のもの
    （On2 のその場の右回りは 1（早ければ 8）から、左回り・CBL＋ターンは 2 から回る。7〜8 拍目の回り始めは次の
    8 カウントのターンのプレップか早い回り始め）"""
    if TURN_SPILL_BEATS is None or not (beat and beat > 0):
        return t0 - 0.3, t1
    s = max(0.0, (8 - TURN_SPILL_BEATS) * beat)
    return t0 - max(0.3, s), t1 - s


def cv_turn_pick(summary, t0, t1, beat=None, by="follower"):
    """行の CV のターンのうち、向きがあって一番多く回ったもの（spin_summary）。無ければ向きの無いもの、それも無ければ None"""
    lo, hi = turn_window(t0, t1, beat)
    best = None
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "Turn" or e.get("by") != by:
            continue
        s = spin_summary(e)
        if not _num(s["a"]) or not (lo <= s["a"] < hi):
            continue
        key = (s["dir"] is not None, s["turns"] or 0)
        if best is None or key > best[0]:
            best = (key, s)
    return best[1] if best else None


def cv_spin_info(summary, t0, t1, by="follower", beat=None):
    """行の中で回り始めた CV のターン（全フレームで数え直した spin）: {"dir", "turns", "dur"}。
    dir/turns は全部の run が同じ向きのときだけ（左に回ってから右に回り直した等は数が当てにならないので None）。
    dur は回っていた区間の秒数（無ければ None）。ターンが無ければ None"""
    if TURN_PICK != "first":
        return cv_turn_pick(summary, t0, t1, beat, by)
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "Turn" or e.get("by") != by:
            continue
        sp = e.get("spin") or {}
        a, b = sp.get("from", e.get("t")), sp.get("to")
        if not _num(a) or not (t0 - 0.3 <= a < t1):
            continue
        runs = [r for r in sp.get("runs") or [] if r.get("dir") in DIR_SHORT and _num(r.get("turns"))]
        dirs = {r["dir"] for r in runs}
        one = len(dirs) == 1
        return {"dir": next(iter(dirs)) if one else None,
                "turns": sum(r["turns"] for r in runs) if one else None,
                "dur": (b - a) if _num(b) and b > a else None}
    return None


def apply_rotation_prior(mv, spin, beat):
    """回転数の目安（ROT_PRIOR）は穴埋めと上限だけに使う。戻り値は直した印（変えなければ None）。
    - 数が無いとき: CV の回転（同じ向きの run だけ）があればその数、無ければ技の普通の回数で埋める
    - 数があるときは目安の最寄りへ寄せない（Claude・CV の数が目安より多くても下げない）。以前は寄せていたが、
      正解表で寄せた行は 5 行とも悪化した（8c312c6d 4.1 2→1½・正解 3 等。目安より多く回るのが普通）。
      6 本の回転数の誤差 .469 → .406（docs/salsa-knowledge/README.md 反映済み 16）
    - 拍の上限: 回転に使える拍（TURN_WINDOW_BEATS。CV の回転区間がそれより長ければその拍数。CV の区間は見えていた
      間だけなので下限であって上限ではない）÷ MIN_BEATS_PER_ROT。MAX_ROT と合わせて二重の歯止め
    元の値は turn.claudeRotations、寄せた理由は turn.rotationSource（prior / beats）に残す"""
    turn = mv.get("turn")
    if not isinstance(turn, dict):
        return None
    prior = ROT_PRIOR.get(mv.get("move"))
    if mv.get("move") == "leader_turn" and turn.get("by") != "leader":
        prior = None
    if not _num(turn.get("rotations")):
        # 数が無いときだけ目安で埋める（CV の数があればそれ）
        cv = spin.get("turns") if spin and spin.get("dir") in (turn.get("direction"), None) else None
        fill = cv if _num(cv) and cv > 0 else (prior[0] if prior else None)
        if fill is None:
            return None
        turn["rotations"] = fill
        turn["rotationSource"] = "cv" if fill == cv else "prior"
        return f"rotations:None->{fill}({turn['rotationSource']})"
    r = turn["rotations"]
    new, src = r, None
    if beat and beat > 0:
        dur = (spin or {}).get("dur")
        beats = max(TURN_WINDOW_BEATS, dur / beat if _num(dur) else 0.0)
        cap = max(0.5, math.floor(beats / MIN_BEATS_PER_ROT * 2) / 2)
        if new > cap:
            new, src = cap, "beats"
    if new == r:
        return None
    turn.setdefault("claudeRotations", r)
    turn["rotations"] = new
    turn["rotationSource"] = src
    return f"rotations:{r}->{new}({src})"


SPILLED_TURN = True         # ターンの無いベーシック・持ち替えの行の終わりに溢れた女性のターンを、その行のターンにする
SPILLED_MOVES = {"basic", "hand_change"}


def spilled_turn(mv, summary, t0, t1, t2, beat):
    """行の終わり（TURN_SPILL_BEATS 拍目以降）に回り始めた女性の CV のターンは次の行のものとして扱う（turn_window）が、
    次の行がもっと大きいターンを持っていて選ばれなかったとき、そのターンはどの行にも入らず消える。
    ターンの無いベーシック・持ち替えの行なら、そのターンをこの行のターンにする（向きが 1 方向で決まるときだけ。
    回転数は CV の数、½ でもよい）。t2 は次の行の終わり。戻り値は直した印（変えなければ None）。
    正解表では 8c312c6d 12.7（左 ½ の直後に右 2½ が続き、後ろの行が右 2½ を取って前の行は「ベーシック」になっていた）"""
    if not SPILLED_TURN or mv.get("move") not in SPILLED_MOVES or mv.get("turn") or not (beat and beat > 0) \
            or TURN_SPILL_BEATS is None:
        return None
    lo = t1 - max(0.3, (8 - TURN_SPILL_BEATS) * beat)
    nxt = cv_turn_pick(summary, t1, t2, beat) if t2 is not None else None
    best = None
    for e in (summary or {}).get("events") or []:
        if not isinstance(e, dict) or e.get("type") != "Turn" or e.get("by") != "follower":
            continue
        s = spin_summary(e)
        if not _num(s["a"]) or not (lo <= s["a"] < t1) or s["dir"] not in DIR_SHORT or not _num(s["turns"]) \
                or s["turns"] <= 0:
            continue
        if nxt and _num(nxt.get("a")) and abs(nxt["a"] - s["a"]) < 1e-6:
            continue   # 次の行が取ったターン
        if best is None or s["turns"] > best["turns"]:
            best = s
    if not best:
        return None
    d = best["dir"]
    mv["turn"] = {"by": "follower", "direction": d, "rotations": max(0.5, min(MAX_ROT, round_half(best["turns"]))),
                  "directionSource": "cv", "rotationSource": "cv"}
    mv["move"] = f"{d}_turn"
    mv["name"] = DEFAULT_NAME[mv["move"]]
    return f"spilledTurn:{d}"


FOLLOWER_FIRST_MOVES = {"basic", "hand_change", "leader_turn"}   # 女性の CV のターンがあれば女性のターンを付ける行


def prefer_follower_turn(mv, fspin):
    """1 行に書けるターンは 1 つなので、女性のターンを主（turn）にし、男のターンは leaderTurn に移す。
    - 行のターンが男（leader_turn 等）で、行の中で女性の CV のターン（向きのそろった 1 回転以上）が回り始めていれば、
      女性のターンを turn に、男のターンを leaderTurn に
    - ベーシック・持ち替えの行に女性の CV のターンがあれば、ターンを付ける
    どちらも CV の向き・回転数で、その場のターン（left_turn / right_turn）にして「?」を付ける（入れ替わりがあれば
    この後の check_pass が CBL＋ターンにする）。戻り値は直した印（変えなければ None）。
    正解表では 2fda2815 5.9（CBL 直後の女性の左 1½ が男のライトターンの行に入る）・screenrec 16.4・img1884 44.1 等"""
    turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else None
    by = (turn or {}).get("by")
    if by in ("follower", "both") or not fspin or fspin.get("dir") not in DIR_SHORT or not _num(fspin.get("turns")) \
            or fspin["turns"] < 1:
        return None
    move = mv.get("move")
    to_cbl = FILL_CBL_TURN and move == "cbl"
    if not (by == "leader" or move in FOLLOWER_FIRST_MOVES or to_cbl):
        return None
    if by == "leader":
        mv["leaderTurn"] = {"direction": turn.get("direction"), "rotations": turn.get("rotations")}
    d = fspin["dir"]
    mv["turn"] = {"by": "follower", "direction": d, "rotations": max(0.5, min(MAX_ROT, round_half(fspin["turns"]))),
                  "directionSource": "cv", "rotationSource": "cv"}
    if move in CBL_MOVES:
        # CBL の行の女性のターン = CBL＋ターン（通過の半回転は analyze_pair が女性のターンに出さない。README 23）
        mv["move"] = "cbl_inside_turn" if d == "left" else "cbl_outside_turn"
        mv["name"] = DEFAULT_NAME[mv["move"]]
        return f"followerTurn:{move}->{mv['move']}"
    mv["move"] = f"{d}_turn"
    mv["name"] = DEFAULT_NAME[mv["move"]]
    return f"followerTurn:{move}->{mv['move']}"


def read_in_flow(mv):
    """続き写真で流れを通して読んだ行か（runner が story を書く）。技の種類・向き・回転数を CV で書き換えず、食い違いは印だけ付ける。
    CV のターンは 2 つの動き（前のターンの終わり＋次の半回転）を足して数えることがある（116859cb の 1 行目:
    Claude の左を CV の右 2 回転に書き換えて間違いにした。2027-01-01 ユーザー指摘）"""
    return isinstance(mv.get("story"), dict)


def flag_direction(mv, spin, turns=None, t0=None, t1=None):
    """read_in_flow の行用: 向きが測定と逆なら、書き換えずに測った向きを残して自信を下げる。戻り値は印（同じなら None）。
    turns = summary.danceTurns（全コマを通した体の向き。dance_track.turn_list）があれば、男女それぞれをそれで確かめる。
    無ければ従来の CV のターン（前のターンの終わりと次の半回転を足して数えることがある）"""
    turn = mv.get("turn")
    if turns is not None:
        told = [(turn.get("by"), turn)] if isinstance(turn, dict) else []
        told += [("leader", mv["leaderTurn"])] if isinstance(mv.get("leaderTurn"), dict) else []
        for by, t in told:
            if t.get("direction") not in DIR_SHORT:
                continue
            same = other = 0.0
            for q in turns:
                if q["by"] != by and by != "both":
                    continue
                part = max(0.0, min(q["t1"], t1) - max(q["t0"], t0)) / max(0.05, q["t1"] - q["t0"])
                n = q["turns"] * part
                same, other = (same + abs(n), other) if (n > 0) == (t["direction"] == "left") else (same, other + abs(n))
            if same < 0.25 and other >= 0.4:
                t["cvDirection"] = "right" if t["direction"] == "left" else "left"
                return f"directionDiffers:{by}:{t['direction']}"
        return None
    if not isinstance(turn, dict) or turn.get("by") not in ("follower", "both") or spin is None \
            or turn.get("direction") not in DIR_SHORT or turn["direction"] == spin[0]:
        return None
    turn["cvDirection"] = spin[0]
    return f"directionDiffers:{turn['direction']}/{spin[0]}"


def check_direction(mv, spin):
    """Claude の回る向きが CV の数えた向きと逆なら CV に合わせて「?」を付ける。戻り値は直した印（変えなければ None）。
    Claude はストリップ画像（上限 12 件）の無いターンを推測で書くことがあり、581ef6a2 の 0:01.76 の行は
    「右回り2回」だったが、コマを追うと 正面→背中→左向き→正面→右向き の左回り（CV も左 1 回）だった"""
    turn = mv.get("turn")
    if not isinstance(turn, dict) or turn.get("by") not in ("follower", "both") or spin is None:
        return None
    d, n = spin
    if turn.get("direction") not in DIR_SHORT or turn["direction"] == d:
        return None
    turn["claudeDirection"] = turn["direction"]
    turn["direction"] = d
    turn["directionSource"] = "cv"
    turn["rotations"] = max(0.5, min(MAX_ROT, round_half(n)))
    return f"direction:{turn['claudeDirection']}->{d}"


def check_pass(mv, cv_side):
    """CV の立ち位置と技の種類の食い違いを直す。戻り値は直した内容の印（変えなければ None）。
    - 左右が入れ替わったのにパスの無い技（ベーシック・その場のターン）→ CBL 系に付け替えて「?」
      （その場のターンは CBL＋ターン。向きと手からインサイド/アウトサイドを決める）。それ以外の技は通る側だけ埋めて「?」
    - CBL 系なのに入れ替わっていない → 種類はそのまま（隠れて読めない・撮影位置が回り込むことがある）で「?」を付ける"""
    s = mv.get("sides") or {}
    a, b = s.get("followerStart"), s.get("followerEnd")
    if a is None or b is None:
        return None
    move = mv.get("move")
    if a != b and move not in CBL_MOVES and s.get("swapAt"):
        if move == "basic":
            mv["move"] = "cbl"
        elif move in IN_PLACE_TURNS:
            turn = mv.get("turn") or {}
            d = turn.get("direction")
            kind = turn_kind(turn, turn_hold(mv))
            if kind == "inside" or (kind is None and d == "left"):
                mv["move"] = "cbl_inside_turn"
            elif kind == "outside" or (kind is None and d == "right"):
                mv["move"] = "cbl_outside_turn"
            else:
                mv["move"] = "cbl"
        if mv.get("passSide") not in ("left", "right"):
            mv["passSide"] = cv_side
        return f"swapButNoPass:{move}->{mv['move']}"
    if a == b and move in CBL_MOVES:
        return f"passButNoSwap:{move}"
    return None


SWAP_TO_CBL_MOVES = {"other", "wrap", "copa"}   # CV の入れ替わりが入っていたら CBL 系に寄せる技（名前の付けにくい速い組み合わせ）


def cv_swaps_in(summary, t0, t1):
    """行の中の CV の CBL イベント（腰の交差の時刻の順）"""
    ev = [e for e in (summary or {}).get("events") or []
          if isinstance(e, dict) and e.get("type") == "CBL" and _num(e.get("t")) and t0 <= cross_t(e) < t1]
    return sorted(ev, key=cross_t)


def check_multi_swap(mv, swaps):
    """1×8 に入れ替わりが 2 回ある（通って戻る・CBL を 4 拍で 2 回）と Claude は別の名前（move = other 等）にしがちで、
    振付シートでも評価でも入れ替わりの行にならない（2fda2815 3.2「CBL→アンダーアーム?」、screenrec 9.7・19.8
    「アラウンド・ザ・ワールド?」等）。CV の入れ替わりが入った other / wrap / copa の行は CBL 系に寄せる
    （女性のターンがあれば CBL＋インサイド/アウトサイド、無ければ CBL）。
    入れ替わりが 2 つ以上の other / wrap / copa / cbl の行は「CBL×2」、2 回の通る側（pass.side）が逆なら「CBL＋逆CBL」。
    元の名前は claudeName に残す。戻り値は直した印（変えなければ None）"""
    move = mv.get("move")
    if not swaps or move not in SWAP_TO_CBL_MOVES | {"cbl"}:
        return None
    if move == "cbl" and len(swaps) < 2:
        return None
    turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else {}
    d = turn.get("direction") if turn.get("by") in ("follower", "both") else None
    new = "cbl"
    if len(swaps) < 2 and d in DIR_SHORT:
        new = "cbl_inside_turn" if d == "left" else "cbl_outside_turn"
    mv.setdefault("claudeName", mv.get("name"))
    mv["move"] = new
    if len(swaps) >= 2:
        sides = [(e.get("pass") or {}).get("side") for e in swaps[:2]]
        rev = sides[0] in ("left", "right") and sides[1] in ("left", "right") and sides[0] != sides[1]
        mv["name"] = "CBL＋逆CBL" if rev else "CBL×2"
        mv["swapCount"] = len(swaps)
    else:
        mv["name"] = DEFAULT_NAME[new]
    if mv.get("passSide") not in ("left", "right"):
        mv["passSide"] = (swaps[0].get("pass") or {}).get("side") if (swaps[0].get("pass") or {}).get("side") in ("left", "right") else None
    return f"multiSwap:{move}->{new}x{len(swaps)}"


INSIDE_NEAR_BEATS = 4.0  # インサイドターンの行の外でも、この拍数（半分の 8 カウント）以内の入れ替わりはその技のパスとみなす


def check_inside_turns(out, beat, timing, summary=None):
    """移動しながらの女性のターンは普通 CBL と組む（CBL＋インサイド/アウトサイド: 女性は 2 で男の横を抜けながら
    2-3-(4)-5 で 1½）。その場のターン（左回り・右回り）の行で入れ替わりが無いとき:
    - 前後の行の、この行から半分の 8 カウント以内に CV の入れ替わりがあり、その行が CBL 系でない（入れ替わりの
      持ち主がいない）なら、この行を CBL＋インサイド（左回り）/ CBL＋アウトサイド（右回り）に付け替えて「?」を付ける
      （インサイド/アウトサイドを手で決めていた頃は、女の左手の右回りも「インサイド」としてここで付け替えていた）
    - そうでなければ、その場のターンのまま。入れ替わりの無い左回転・右回転は普通の技（MG の Left turn / Right turn）
      なので「?」は付けない（on2-timing-and-terms.md §8-7）。以前はインサイドに「?」を付けていた
    戻り値は直した印のリスト（付け替えたものだけ）"""
    fixes = []
    for k, mv in enumerate(out):
        turn = mv.get("turn") or {}
        sides = mv.get("sides")
        kind = turn.get("kind")
        if mv.get("move") not in IN_PLACE_TURNS or kind not in KIND_WORD or not sides or sides.get("swapAt"):
            continue
        target = f"cbl_{kind}_turn"
        t0 = mv["start"]
        t1 = out[k + 1]["start"] if k + 1 < len(out) else t0 + mv["counts"] * beat
        near = None
        for j in (k - 1, k + 1):
            # CBL 系の行の入れ替わりはその行のもの。2 つ以上あるとき近い端の 1 つを取るのも試したが、正解表で
            # 行の一致が 0.914 → 0.862（581ef6a2）/ 0.786 → 0.768（2f4b6919）に落ちたので入れていない
            if not (0 <= j < len(out)) or out[j].get("move") in CBL_MOVES:
                continue
            for s in (out[j].get("sides") or {}).get("swapAt") or []:
                if t0 - INSIDE_NEAR_BEATS * beat <= s < t1 + INSIDE_NEAR_BEATS * beat:
                    near = (j, s)
        if near:
            fix = f"turnNearSwap:{mv['move']}->{target}@{near[1]}"
            mv["move"] = target
            mv["passSide"] = mv.get("passSide") if mv.get("passSide") in ("left", "right") else None
            rot = apply_rotation_prior(mv, cv_spin_info(summary, t0, t1, beat=beat), beat)
            if rot:
                mv["rotationCheck"] = rot
            mv["name"] = turn_name(mv) or DEFAULT_NAME[target]
            mv["steps"] = template_steps(mv, timing)
            mv["stepsSource"] = "template"
            mv["passCheck"] = mv.get("passCheck") or fix
            mark_uncertain(mv)
            fixes.append(fix)
    return fixes


def refresh_row(mv, timing):
    """技の種類を付け替えた行の名前・ターンの kind・steps を作り直す"""
    turn = mv.get("turn")
    if isinstance(turn, dict):
        turn.pop("kind", None)
        kind = turn_kind(turn)
        if kind:
            turn["kind"] = kind
    mv["name"] = turn_name(mv) or DEFAULT_NAME.get(mv.get("move"), mv.get("name"))
    mv["steps"] = template_steps(mv, timing)
    mv["stepsSource"] = "template"


def move_ghost_cbl_back(out, summary, timing, beat):
    """入れ替わりの無い CBL 系の行（幽霊の CBL）の直前の行に、持ち主の無い入れ替わり（CBL 系でない行の swapAt）が
    あるとき、CBL を前の行に移す（Claude の CBL の行が 1 行遅れた形。2fda2815 11.1〜13.8: 13.2 の CBL が
    「右回りターン」の行の 7 拍目に入り、次の行が入れ替わりの無い「リバース CBL」になる）。
    前の行は CBL 系（女性のターンがあれば CBL＋ターン、男のターンは leaderTurn へ）、幽霊の行は女性のターンが
    あればその場のターン、無ければベーシック。両方に「?」を付ける。戻り値は直した印のリスト"""
    fixes = []
    for k in range(1, len(out)):
        mv, prev = out[k], out[k - 1]
        s, ps = mv.get("sides"), prev.get("sides")
        if mv.get("move") not in CBL_MOVES or not s or s.get("swapAt") or not ps or not ps.get("swapAt") \
                or prev.get("move") in CBL_MOVES:
            continue
        t0 = mv["start"]
        t1 = out[k + 1]["start"] if k + 1 < len(out) else t0 + mv["counts"] * beat
        if cv_swaps_in(summary, t0, t1):
            continue
        # 前の行を CBL 系に
        pturn = prev.get("turn") if isinstance(prev.get("turn"), dict) else None
        old_prev, old_mv = prev.get("move"), mv.get("move")
        if pturn and pturn.get("by") == "leader":
            prev["leaderTurn"] = {"direction": pturn.get("direction"), "rotations": pturn.get("rotations")}
            prev["turn"] = pturn = None
        d = (pturn or {}).get("direction") if (pturn or {}).get("by") in ("follower", "both") else None
        prev["move"] = "cbl_inside_turn" if d == "left" else "cbl_outside_turn" if d == "right" else "cbl"
        if prev.get("passSide") not in ("left", "right"):
            prev["passSide"] = mv.get("passSide") if mv.get("passSide") in ("left", "right") else None
        # 幽霊の行をターン（無ければベーシック）に
        turn = mv.get("turn") if isinstance(mv.get("turn"), dict) else None
        if turn and turn.get("by") in ("follower", "both") and turn.get("direction") in DIR_SHORT:
            mv["move"] = f"{turn['direction']}_turn"
        elif turn and turn.get("by") == "leader":
            mv["move"] = "leader_turn"
        else:
            mv["move"] = "basic"
        mv["passSide"] = None
        for row, old in ((prev, old_prev), (mv, old_mv)):
            row.setdefault("claudeName", row.get("name"))
            row["passCheck"] = f"ghostCblBack:{old}->{row['move']}"
            refresh_row(row, timing)
            mark_uncertain(row)
        fixes.append(f"ghostCblBack@{t0}")
    return fixes


def turn_start(e):
    """CV のターンの始まりの時刻（spin.from → span.from → t）"""
    for k in ("spin", "span"):
        v = (e.get(k) or {}).get("from")
        if _num(v):
            return float(v)
    return float(e["t"]) if _num(e.get("t")) else None


def has_follower_turn(mv):
    turn = mv.get("turn")
    # "both"（語彙外。Sonnet が男女とも回る行に書くことがある）も女性が回っている
    return isinstance(turn, dict) and turn.get("by") in (None, "follower", "both")


def pull_turn_heads(out, summary, beat):
    """女性のターンのある行の頭が CV の女性のターンの始まりより後ろにずれていて、ターンが前の行（ターン無し）に
    入ってしまう行の頭を、ターンの始まりの拍まで前へ戻す（拍の格子の上で）。戻した行の一覧を返す。
    例: screenrec 21.7 の右回り 1.5 は Claude の行が 22.0 から、CV のターンの始まりは 21.79。
    Sonnet で 2 件。Opus の行は始まりより前に頭があり、変わらない"""
    if not TURN_HEAD_PULL_BEATS or not _num(beat) or beat <= 0:
        return []
    starts = [turn_start(e) for e in (summary or {}).get("events") or []
              if e.get("type") == "Turn" and e.get("by") == "follower"]
    starts = [s for s in starts if s is not None]
    pulled = []
    for k in range(1, len(out)):
        mv, prev = out[k], out[k - 1]
        if not has_follower_turn(mv) or has_follower_turn(prev):
            continue
        head = mv["start"]
        cand = [s for s in starts if head - TURN_HEAD_PULL_BEATS * beat <= s < head]
        if not cand:
            continue
        n = math.ceil((head - min(cand)) / beat - 1e-6)
        new = head - n * beat
        if new - prev["start"] < TURN_HEAD_MIN_BEATS * beat:
            continue
        # counts（8 の倍数）は変えない。行の頭の時刻だけ動かす（前の行の終わりは次の行の頭で決まる）
        mv["start"] = round(new, 2)
        mv["turnHeadPull"] = {"from": round(head, 2), "beats": n}
        pulled.append(mv["turnHeadPull"])
    return pulled


def mark_uncertain(mv):
    """自信を下げ、名前に「?」を付ける（アプリが推定バッジを出す）"""
    c = mv.get("confidence")
    mv["confidence"] = min(c, LOW_CONF) if _num(c) else LOW_CONF
    name = mv.get("name") or ""
    if not re.search(r"[?？]$", name):
        mv["name"] = name + "?"


def resolve_timing(routine, result, default=None):
    """On1/On2。Claude が on1/on2 と書いていればそれ、無い・unclear なら default（既定 DEFAULT_TIMING = On2）。
    前回ここで既定を入れた routine.timing（timingSource=default）は Claude の判断として扱わない。
    戻り値 (timing, source)"""
    cands = [(result.get("style") or {}).get("onBeat")]
    if routine.get("timingSource") != "default":
        cands.insert(0, routine.get("timing"))
    for v in cands:
        if v in ("on1", "on2"):
            return v, "claude"
    return (default if default in ("on1", "on2") else DEFAULT_TIMING), "default"


def clean_steps(steps):
    """Claude が書いた steps を検査（最大2行・各欄 12 文字まで）。使えなければ None"""
    if not isinstance(steps, list):
        return None
    out = []
    for s in steps[:2]:
        if not isinstance(s, dict):
            continue
        c = str(s.get("count") or "").strip()
        l = str(s.get("leader") or "").strip()[:12]
        f = str(s.get("follower") or "").strip()[:12]
        if c and (l or f):
            out.append({"count": c[:8], "leader": l, "follower": f})
    return out or None


# ---------------------------------------------------------------- 本体

def normalize(result, summary, duration=None, default_timing=None, tracks=None, swap_beat=None):
    """_normalize の入口。handLeadIn があるときは、まず写しで 1 回通して最終の行頭（位相補正・頭の引き込み後の実時刻）を得て、
    本番の 1 回目でそれを使って handLeadIn の範囲と比べる（handLeadIn の時刻は動画の実時刻。行の判定に使う内部の格子の時刻は
    位相補正で最終の start とずれる）。行数が合わなければ内部の時刻のまま"""
    if FINAL_WINDOW or (LEAD_IN_HOLD and isinstance(summary, dict) and isinstance(summary.get("handLeadIn"), dict)):
        import copy
        tmp = copy.deepcopy(result)
        _normalize(tmp, summary, duration, default_timing, tracks, swap_beat)
        fs = [m.get("start") for m in ((tmp.get("routine") or {}).get("moves") or [])]
        return _normalize(result, summary, duration, default_timing, tracks, swap_beat, final_starts=fs)
    return _normalize(result, summary, duration, default_timing, tracks, swap_beat)


def _normalize(result, summary, duration=None, default_timing=None, tracks=None, swap_beat=None, final_starts=None):
    """result（dict）の routine を整えて返す（result をその場で書き換える）。
    default_timing: Claude が on1/on2 を決めなかったときの数え方（None なら DEFAULT_TIMING）
    tracks: analyze_pair の tracks.json（主ペアの立ち位置を読む。None なら立ち位置と整合チェックは省く）"""
    routine = result.get("routine")
    if not isinstance(routine, dict):
        return result
    raw = routine.get("rawMoves") if isinstance(routine.get("rawMoves"), list) else routine.get("moves")
    if not isinstance(raw, list) or not raw:
        return result
    moves = [dict(m) for m in raw if isinstance(m, dict) and _num(m.get("start")) and m["start"] >= 0]
    checked = routine.get("checked") is True   # 測った動き・手の読み取りと突き合わせ済みの行（finalReader.ts）。名前・手・回転数を計測や型で書き換えない
    moves.sort(key=lambda m: m["start"])
    if not moves:
        return result
    timing, timing_src = resolve_timing(routine, result, default_timing)
    segs = (summary or {}).get("danceSegments")   # 踊りの区間（scene.py）。一時停止・動画が頭に戻った後に始まる行は捨てる
    if isinstance(segs, list) and segs:
        tail = DEFAULT_UNIT8 / 4 if checked else 0   # 行は 5 から始まる。動画が最後の行の「1」の前で終わっても、5-6-7 は踊っている（motion_facts.bars と同じ、2 拍あれば行）
        moves = [m for m in moves if any(a - DEFAULT_UNIT8 / 2 <= m["start"] < b + tail for a, b in segs)] or moves
        if _num(duration):
            duration = min(duration, max(b for _, b in segs))

    beats = grid_from_beats(summary)
    manual_phase_used = False
    starts = [m["start"] for m in moves]
    if duration is None or not _num(duration):
        duration = None
    swap_fit = None
    mp = (summary or {}).get("manualPhase")
    manual_sec = float(mp["sec"]) if isinstance(mp, dict) and _num(mp.get("sec")) else None   # 無音の動画に人が置いたカウント 1
    est = (summary or {}).get("countEstimate")   # 足と技が別々に一致した無音の「1」（count_estimate.py）。人が置いた 1 があればそちら
    est = est if isinstance(est, dict) and est.get("status") == "ok" \
        and _num(est.get("count1Sec")) and _num(est.get("period8Sec")) and est["period8Sec"] > 0 else None
    if est and manual_sec is not None:
        # 人が置いた 1 がある: 1 周の長さは足と技、位置は人。0.7 拍より食い違うときは足と技を使わない
        p = float(est["period8Sec"])
        off = ((manual_sec - float(est["count1Sec"])) / p + 0.5) % 1 - 0.5
        est = dict(est, count1Sec=manual_sec) if abs(off) * 8 <= 0.7 else None
        manual_phase_used = est is not None
    provisional = False   # 位相を確定できず暫定の格子を使ったか（無音で入れ替わりの門に落ちたとき）
    sb = swap_beat if _num(swap_beat) else swap_beat_for(summary)
    downbeat = downbeat_from_beats(summary) if beats else None
    if beats:
        period, beat, first = beats
        if downbeat:
            # 音（楽器の打点）と踊り（CBL の通過・ターン）で決めたカウント 1 を 8 カウントの頭にする
            phase = float(downbeat["sec"]) % period
        else:
            phase = audio_phase_from_swaps(swap_times(summary), period, beat, first, sb)
            if phase is None:
                phase = best_phase(starts, period, [first + beat * k for k in range(8)])
        tempo_src = "audio"
    elif est:
        period = float(est["period8Sec"])
        beat, phase, tempo_src = period / 8, float(est["count1Sec"]) % period, "feet"
    else:
        guess = salsa_unit8(unit8_from_routine(moves)) or DEFAULT_UNIT8
        swaps = swap_times(summary)
        swap_fit = fit_grid_to_swaps(swaps, guess, duration or (max(starts) + guess), turn_times(summary),
                                     swap_beat=sb, chance_gate=(summary or {}).get("frameClock") == "pts")
        provisional = False
        if not swap_fit:
            # 門で落ちた: 入れ替わりが SWAP_MIN 件以上あれば、事前範囲＋入れ替わりの最良値を暫定の格子にする。
            # 位相の手がかりは Claude の生出力に依らないので、再解析で count が動かない。確定ではないので provisional
            provisional = True
            if SWAP_PROVISIONAL:
                swap_fit = fit_grid_to_swaps(swaps, guess, duration or (max(starts) + guess), turn_times(summary),
                                             swap_beat=sb, chance_gate=False, force=True, period_range=SWAP_TEMPO_RANGE)
        if swap_fit:
            period = swap_fit["period"]
            phase = (swap_fit["head0"] * period) % period
            tempo_src = "swaps"
            if manual_sec is not None:
                # 周期・ドリフトは当てはめのまま、8 カウントの頭の 1 つが manual_sec に来るように位相だけ置き換える
                head0 = grid_cycles(manual_sec, period, swap_fit["drift"], swap_fit["span"]) % 1
                swap_fit = dict(swap_fit, head0=head0)
                phase = (head0 * period) % period
                manual_phase_used = True
        else:
            period, phase = fit_grid(starts, guess)
            tempo_src = "routine"
            if manual_sec is not None:
                phase = manual_sec % period
                manual_phase_used = True
        beat = period / 8
    if duration is None:
        duration = moves[-1]["start"] + period

    # 8 カウントの頭の時刻の並び（等速なら phase + k×period。drift があれば少しずつ伸び縮みする）
    if swap_fit:
        heads = swap_heads(swap_fit, max(duration, starts[-1]))
    else:
        k0 = math.floor((0 - phase) / period) - 1
        k1 = math.ceil((max(duration, starts[-1]) - phase) / period) + 1
        heads = [phase + k * period for k in range(k0, k1 + 1)]
        if tempo_src == "feet" and not manual_phase_used and est.get("parts"):   # 途中で 4 拍足した動画: 線が替わった所から、後ろの線の頭
            import count_line
            one, per = count_line.make(est)
            heads = [t for a, b, o, p in count_line.parts(one, per)
                     for t in (o + k * p for k in range(math.floor(-o / p) - 1, math.ceil((max(duration, starts[-1]) - o) / p) + 2))
                     if (a == float("-inf") or t - p / 2 >= a - .1) and t - p / 4 < b]

    if checked and len({nearest_head(heads, m["start"]) for m in moves}) == len(moves):
        # 仕上げの行は、もう 8 カウントに 1 行ずつ・測った通過と突き合わせ済み。通過の時刻で寄せ直すと、技が隣の 8 カウントへずれる
        cells = [nearest_head(heads, m["start"]) for m in moves]
    elif swap_fit:
        cells = align_to_swaps(moves, heads, swaps, sb)
    elif tempo_src == "audio" and AUDIO_ALIGN and swap_times(summary):
        # 音声の格子も、位相はそのまま、Claude の行の割り当てだけ CV の入れ替わりのある 8 カウントに合わせる
        # （無音の格子と同じ align_to_swaps。Claude の行が 1 行ずれて CBL が隣の行に入るのを直す）
        swaps = swap_times(summary)
        cells = align_to_swaps(moves, heads, swaps, sb, has=audio_swap_cells(heads, swaps))
    else:
        cells = [nearest_head(heads, m["start"]) for m in moves]

    # 各技を割り当てた 8 カウントの頭へ。同じ頭（または前の行より前）に寄ったら前の行にまとめる
    groups = []
    for m, g in zip(moves, cells):
        if groups and g <= groups[-1][0]:
            groups[-1][1].append(m)
        else:
            groups.append((g, [m]))

    out = []
    for k, (g, grp) in enumerate(groups):
        mv = merge_group(grp)
        t0 = max(0.0, heads[g])
        if k + 1 < len(groups):
            n8 = groups[k + 1][0] - g
        else:
            n8 = max(1, round((duration - t0) / period))
        mv["start"] = round(t0, 2)
        mv["claudeStart"] = round(grp[0]["start"], 2)   # Claude が映像で読んだ技の始まり（暫定の格子の行の頭に使う。reanchor_rows）
        mv["counts"] = 8 * max(1, n8)
        turn, capped = clean_turn(mv.get("turn"), mv, cv_turns_near(summary, grp[0]))
        if capped and read_in_flow(mv) and isinstance(turn, dict):
            r = (mv.get("turn") or {}).get("rotations")   # 流れで数えた回数は削らない（文の「2回半」と技名が食い違う）
            turn["rotations"] = round_half(r) if _num(r) and 0 < r <= 4 else turn.get("rotations")
        mv["turn"] = turn
        if capped and not checked:
            c = mv.get("confidence")
            mv["confidence"] = min(c, LOW_CONF) if _num(c) else LOW_CONF
        mv["name"] = mv["name"].strip(" ?？") if checked and isinstance(mv.get("name"), str) and mv["name"].strip(" ?？") else short_name(mv.get("name"), mv.get("move"))
        out.append(mv)

    # 立ち位置（女性が画面の左右どちらで始まりどちらで終わるか）を tracks.json から付け、
    # 技の種類（パスの有無）と食い違う行を直す。tracks が無ければ立ち位置は付けない
    runs = pair_sides.settled_runs(pair_sides.follower_series(tracks)) if tracks else []
    if runs:
        crosses = pair_sides.crossings(runs)
        for mv, sides in zip(out, move_sides(out, runs, crosses, beat, duration, swap_times_any(summary))):
            mv["sides"] = sides
    fixes = []
    for k, mv in enumerate(out):
        t0 = mv["start"]
        if EARLY_SWAP_BEATS and k > 0 and out[k - 1].get("move") in CBL_MOVES \
                and (out[k - 1].get("sides") or {}).get("swapAt") and (mv.get("sides") or {}).get("swapAt"):
            # 行の頭の EARLY_SWAP_BEATS 拍以内の入れ替わりだけなら、前の CBL の行の 2 回目の通過の遅れた検出
            s = mv["sides"]
            early = [x for x in s["swapAt"] if x < t0 + EARLY_SWAP_BEATS * beat]
            if early and len(early) == len(s["swapAt"]):
                s["swapAt"] = []
                out[k - 1]["sides"]["swapAt"] = out[k - 1]["sides"]["swapAt"] + early
                mv["swapEarly"] = early
        t1 = out[k + 1]["start"] if k + 1 < len(out) else t0 + mv["counts"] * beat
        if checked:
            pass   # 手は拡大写真から読んである
        elif final_starts and len(final_starts) == len(out) and all(_num(x) for x in final_starts):
            fcount = mv.get("counts") or 8
            apply_lead_in_hold(mv, summary, final_starts[k],
                               final_starts[k + 1] if k + 1 < len(out) else final_starts[k] + fcount * beat)
        else:
            apply_lead_in_hold(mv, summary, t0, t1)
        # Turn と hold の CV イベントは、最終の行頭（実時刻）の窓で当てる（FINAL_WINDOW）。CBL（腰の交差）は位相補正が合わせた内部の窓のまま
        w0, w1, w2 = t0, t1, None
        if FINAL_WINDOW and final_starts and len(final_starts) == len(out) and all(_num(x) for x in final_starts):
            w0 = final_starts[k]
            w1 = final_starts[k + 1] if k + 1 < len(out) else w0 + (mv.get("counts") or 8) * beat
            w2 = (final_starts[k + 2] if k + 2 < len(out) else w1 + (out[k + 1].get("counts") or 8) * beat) if k + 1 < len(out) else None
        seen = read_in_flow(mv)
        ft = None if seen else prefer_follower_turn(mv, cv_spin_info(summary, w0, w1, beat=beat))
        if not ft and not seen:
            t2 = (out[k + 2]["start"] if k + 2 < len(out) else t1 + (out[k + 1].get("counts") or 8) * beat) \
                if k + 1 < len(out) else None
            ft = spilled_turn(mv, summary, w0, w1, w2 if w2 is not None else t2, beat)
        if ft:
            mv["turnCheck"] = ft
            mark_uncertain(mv)
        before = mv.get("move")
        spin = cv_spin(summary, w0, w1, beat=beat)
        flip = flag_direction(mv, spin, (summary or {}).get("danceTurns"), w0 - beat, w1 + beat) if seen else check_direction(mv, spin)
        if flip:
            mv["directionCheck"] = flip
            mark_uncertain(mv)
        # 手が分からない女性のターンは、男が上げた手から普通のつなぎを推す（「?」は付けない）
        if not checked:
            infer_hold(mv, summary, t0, t1, w0, w1)
        fix = None if seen else check_pass(mv, cv_pass_side(summary, t0, t1))
        if fix:
            mv["passCheck"] = fix
            fixes.append(fix)
            if mv["move"] != before and mv["move"] in DEFAULT_NAME:
                mv["name"] = DEFAULT_NAME[mv["move"]]
            mark_uncertain(mv)
        ms = None if seen else check_multi_swap(mv, cv_swaps_in(summary, t0, t1))
        if ms:
            mv["swapCheck"] = ms
            fixes.append(ms)
            mark_uncertain(mv)
            if FILL_CBL_TURN and not mv.get("turnCheck"):
                # other / wrap / copa から CBL にした行も、女性の CV のターンがあれば CBL＋ターン
                ft = prefer_follower_turn(mv, cv_spin_info(summary, w0, w1, beat=beat))
                if ft:
                    mv["turnCheck"] = ft
        # 回転数を技の普通の回数へ（技の種類が決まった後で）
        rot = None if seen else apply_rotation_prior(mv, cv_spin_info(summary, w0, w1, beat=beat), beat)
        if rot:
            mv["rotationCheck"] = rot
        # リードする手: 片手でつないでいれば男性のその手、無ければ CV が見た頭上に上がった手
        mv["leadHand"] = leader_hand(turn_hold(mv) or mv.get("holdStart")) or cv_lead_hand(summary, t0, t1)
        turn = mv.get("turn")
        if isinstance(turn, dict):
            kind = turn_kind(turn, turn_hold(mv))
            turn.pop("kind", None)
            if kind:
                turn["kind"] = kind
                # 技の種類を回る向きに合わせる（Claude の付けた inside/outside・右/左ターンと食い違うことがある。
                # CV の向きで直した行も。例: Claude の「右ターン」で CV が左回り → left_turn）
                if mv["move"] in ("cbl_inside_turn", "cbl_outside_turn"):
                    mv["move"] = f"cbl_{kind}_turn"
                elif mv["move"] in IN_PLACE_TURNS:
                    # その場のターンは右回り/左回りで呼ぶ（インサイド/アウトサイドは CBL と組んだ形の名前。
                    # on2-timing-and-terms.md §8-7: 入れ替わりの無い左回転は left_turn）
                    mv["move"] = f"{turn['direction']}_turn"
        q = bool(re.search(r"[?？]$", mv.get("name") or ""))
        # 流れで読んだ行の名前は 2 つの動きを順に書いてある（「レフト1回→ライト3回」）ので、1 つのターンの名前に縮めない
        tn = None if seen else turn_name(mv)
        if tn:
            mv["name"] = tn if (tn.endswith("?") or not q) else tn + "?"
        steps = clean_steps(mv.get("steps"))
        if timing == "on2" and mv.get("move") in TEMPLATE_FIRST:
            # 決まった On2 の言い回しで（手・通る側・回る向きを欄の値から書く。Claude の steps は
            # On1 の数え方や「手を上げる」だけのことがあり、図・写真の説明と食い違う）
            steps = None
        mv["steps"] = steps or template_steps(mv, timing)
        mv["stepsSource"] = "claude" if steps else "template"

    if not any(read_in_flow(m) for m in out):
        if GHOST_CBL_BACK:
            fixes += move_ghost_cbl_back(out, summary, timing, beat)
        fixes += check_inside_turns(out, beat, timing, summary)

    # カウントの位相: 行の割り当て・行の中身の判定は上の格子のままにして、行の頭の時刻だけを通過の位置で補正する。
    # 音（audio / audio+dance の downbeat）で頭を決めたもの、音の拍に足と技で「1」を合わせたもの（feet。flow_stage.settle_count）は触らない。
    # 人が映像で確かめて置いたカウント 1（manual。set_downbeat.py）も触らない
    phase_fix = 0.0
    phase_ran = False
    old_starts = [m["start"] for m in out]
    # 足と技が別々に一致した 1（feet）も触らない（通過の位置で補正すると 1 拍ずれた）
    fixed_phase = manual_phase_used or tempo_src == "feet"
    if not (downbeat and downbeat.get("source") in TRUSTED_DOWNBEAT_SOURCES) and not fixed_phase:
        old = [m["start"] for m in out]
        phase_ran = True
        sw_t = swap_times(summary)
        delay, n_est = (cv_delay_estimate(tracks, sw_t) if PHASE_DELAY_EST else (None, 0))
        if delay is None:
            delay = PHASE_CV_DELAY_SEC
        phase_fix = phase_shift_beats(old, beat, sw_t, delay)
        if phase_fix:
            for mv, s in zip(out, shift_row_starts(old, beat, phase_fix, sw_t, delay)):
                mv["start"] = round(s, 2)
            phase += phase_fix * beat
        else:
            local = phase_local_shifts(old, beat, sw_t, delay)
            if local:
                for mv, s in zip(out, shift_row_starts(old, beat, local, sw_t, delay)):
                    mv["start"] = round(s, 2)
                routine["phaseLocal"] = [round(x, 2) for x in local]

    # 番号つきの続き写真で読んだ行は、頭のカウントを見て書いてある。CV のターンの時刻へ引っ張らない
    pulled = [] if fixed_phase or any(read_in_flow(m) for m in out) else pull_turn_heads(out, summary, beat)
    if pulled:
        routine["turnHeadPulls"] = len(pulled)

    # 行の頭を動かしたら、行の始まり・終わりの立ち位置も動かした後の窓で読み直す（README 50）。
    # 上の sides は動かす前の窓で読んでいて、頭が 0.5 秒動くと、行の頭のすぐ後ろの入れ替わりを
    # 「入れ替わった後」の側として拾い、その入れ替わりの前の側（正解の from）と食い違う。
    # swapAt（行の中の入れ替わり）は触らない
    if runs and any(round(o, 2) != mv["start"] for o, mv in zip(old_starts, out)):
        for mv, sides in zip(out, move_sides(out, runs, crosses, beat, duration, swap_times_any(summary))):
            mv["sides"]["followerStart"] = sides["followerStart"]
            mv["sides"]["followerEnd"] = sides["followerEnd"]

    routine["phaseDelay"] = {"sec": round(delay, 3), "n": n_est, "source": "estimate" if n_est and delay != PHASE_CV_DELAY_SEC else "default"} if phase_ran else None
    routine["rawMoves"] = raw
    routine["moves"] = out
    routine["timing"] = timing
    routine["timingSource"] = timing_src
    routine["passChecks"] = len(fixes)
    routine["directionChecks"] = sum(1 for m in out if m.get("directionCheck"))
    routine["rotationChecks"] = sum(1 for m in out if m.get("rotationCheck"))
    routine["grid"] = {
        "unitSec": round(period, 3), "beatSec": round(beat, 4), "phaseSec": round(phase % period, 3),
        "source": tempo_src,
    }
    if provisional and not manual_phase_used:
        routine["grid"]["provisional"] = True
    if manual_phase_used:
        routine["grid"]["phaseSource"] = "manual"
    elif tempo_src == "feet":
        routine["grid"]["phaseSource"] = "feet"
    if downbeat:
        routine["grid"]["phaseSource"] = "downbeat"
        routine["grid"]["downbeatSource"] = downbeat.get("source")
        routine["grid"]["downbeatConfidence"] = downbeat["confidence"]
    if swap_fit:
        routine["grid"]["swapR"] = round(swap_fit["R"], 3)
        routine["grid"]["swaps"] = len(swaps)
        routine["grid"]["z"] = round(swap_fit["z"], 2)
        routine["grid"]["z2"] = round(swap_fit["z2"], 2)
        if swap_fit["drift"]:
            routine["grid"]["driftCycles"] = round(swap_fit["drift"], 3)
        routine["grid"]["swapBeat"] = sb
    # Claude が書いた bpm は残す。ここで決めた bpm（bpmSource あり）は毎回決め直す（周期が変わったら追従する）
    if not _num(routine.get("bpm")) or routine.get("bpm") <= 0 or routine.get("bpmSource"):
        routine["bpm"] = round(60 / beat)
        routine["bpmSource"] = tempo_src
    return result


ROW_START_COUNT = 5   # 行（技）の頭のカウント。5 なら 5-6-7-8-1-2-3-4（男が 5-6 で踏み込む準備から 4 まで）。1 なら従来（1-8）


def reanchor_rows(result, start_count=ROW_START_COUNT):
    """行の頭を、カウント 1 の 4 拍前（カウント 5）へ動かす。カウント 1 の時刻（grid.phaseSec の格子）は変えない。
    行の中身（技の種類・通過・ターン・sides）は、これまでの 8 カウント（頭 = カウント 1）で決めたものをそのまま使う
    ＝ 1 つの技が 1 行に収まる（CBL は 5-6 の踏み込み → 1-2-3 で通過）。各行に startCount（頭のカウント）を付け、
    steps は 5-6-7（準備）→ 1-2-3（本体）の並びにする。動画の頭より前に出る行は 0 秒に切り詰め、startCount はその時刻のカウント。
    start_count が 5 以外なら何もしない（従来の 1-8）。
    暫定の格子（grid.provisional。無音でカウント 1 の位置が決まらない）では動かさず、Claude が映像で読んだ技の始まり
    （claudeStart）をカウント 1 として行の頭にする。当て推量の位相でさらに 4 拍前へ出すと、行の映像が前の技になる
    （3ee90993: 右回り 3 回の行が 2.9 → 0.91 秒へ動き、前の技の左回りの映像に「ライトターン」と出た）。
    正解表のある暫定の 3 本で 向き 11/18 → 17/18・rowAgree 34/41 → 40/40"""
    routine = (result or {}).get("routine")
    if start_count != 5 or not isinstance(routine, dict):
        return result
    grid = routine.get("grid") or {}
    beat, period, phase = grid.get("beatSec"), grid.get("unitSec"), grid.get("phaseSec")
    moves = routine.get("moves")
    if not (_num(beat) and beat > 0 and isinstance(moves, list) and moves) or routine.get("rowStartCount") == 5:
        return result
    timing = routine.get("timing")
    if grid.get("provisional") is True and all(_num(mv.get("claudeStart")) for mv in moves):
        for mv in moves:
            mv["start"] = mv["claudeStart"]
            mv["startCount"] = 1
        routine["rowStartCount"] = grid["rowStartCount"] = 1
        return result
    for mv in moves:
        t = mv.get("start")
        if not _num(t):
            continue
        ideal = float(t)   # この行のカウント 1 の時刻
        if ideal <= 0.005 and _num(period) and _num(phase) and period > 0:
            ideal = phase - period if phase > 1e-6 else 0.0   # 0 秒に切り詰められた頭は、格子の上の本当の頭（0 秒以前）に戻す
        new = round(max(0.0, ideal - 4 * beat), 2)
        k = int(round((new - ideal) / beat))
        mv["start"] = new
        mv["startCount"] = k % 8 + 1
        steps = mv.get("steps")
        if mv.get("stepsSource") == "template":
            mv["steps"] = template_steps_from5(mv, timing)
        elif steps:
            mv["steps"] = swap_steps(steps)
    routine["rowStartCount"] = 5
    if isinstance(routine.get("grid"), dict):
        routine["grid"]["rowStartCount"] = 5
    return result


PATH_QUIET = 0.3     # 行の境目の前後この秒数のうち、2 人がいちばん回っていない瞬間を「始まり・終わり」として見る
PATH_TURNING = 200   # それでもどちらかがこの速さ [度/秒] より速く回っていれば「回っている途中」（並び方は書かない）


def path_at(paths, t):
    """t のころの 2 人（summary.dancePath = dance_track.path_list の並び）: (並び方, 女が画面の右にどれだけずれているか [m])。
    並び方は face 向かい合う / shadow_f 女が前で同じ向き / shadow_m 男が前で同じ向き / back 背中合わせ / side 横並び / None 回っている途中。
    その時刻の記録が無ければ None"""
    for p in paths:
        m, w, dt = p["leader"], p["follower"], p["dt"]
        n = len(m["yaw"])
        ks = [k for k in range(n) if abs(p["t0"] + k * dt - t) <= PATH_QUIET + 1e-6]
        if not ks:
            continue

        def spin(k):
            a, b = max(0, k - 1), min(n - 1, k + 1)
            return max(abs(q["yaw"][b] - q["yaw"][a]) for q in (m, w)) / (max(1, b - a) * dt)
        k = min(ks, key=lambda k: spin(k) + 100 * abs(p["t0"] + k * dt - t))
        dx, dz = w["x"][k] - m["x"][k], w["z"][k] - m["z"][k]
        if spin(k) > PATH_TURNING:
            return None, dx
        to = math.degrees(math.atan2(dx, dz))                     # 男から見た女の方角（yaw と同じ測り方）
        off = lambda a: abs((a + 180) % 360 - 180)                # 正面からのずれ
        bm, bw = off(to - m["yaw"][k]), off(to + 180 - w["yaw"][k])
        front = ["front" if v <= 60 else "behind" if v >= 120 else "side" for v in (bm, bw)]
        return {("front", "front"): "face", ("front", "behind"): "shadow_f", ("behind", "front"): "shadow_m",
                ("behind", "behind"): "back"}.get(tuple(front), "side"), dx
    return None


def apply_path(result, summary):
    """流れで読んだ行（story）の始まりと終わりの並び方と立ち位置を、全コマを通した体の動き（summary.dancePath。3D の人形と同じ材料）で書く。
    facing = {start, end}（path_at の並び方）。技の種類と回転数から組み立てる「始 → 終」は、途中で 2 つ回る行などでずれるため"""
    routine = (result or {}).get("routine") or {}
    paths = (summary or {}).get("dancePath")
    rows = [m for m in routine.get("moves") or [] if isinstance(m, dict) and _num(m.get("start"))]
    if not (isinstance(paths, list) and paths and rows and all(read_in_flow(m) for m in rows)):
        return result
    unit = (routine.get("grid") or {}).get("unitSec")
    edges = [m["start"] for m in rows] + [rows[-1]["start"] + (unit if _num(unit) else DEFAULT_UNIT8)]
    at = [path_at(paths, t) for t in edges]
    swaps = [c["t"] for c in pair_sides.crossings(pair_sides.settled_runs(pair_sides.path_series(paths)))]
    for mv, a, b, t0, t1 in zip(rows, at, at[1:], edges, edges[1:]):
        mv["facing"] = {"start": a and a[0], "end": b and b[0]}
        mv["sides"] = dict(mv.get("sides") or {}, swapAt=[t for t in swaps if t0 <= t < t1])
        for key, v in (("followerStart", a), ("followerEnd", b)):
            if v and abs(v[1]) >= pair_sides.PATH_SIDE_M:
                mv["sides"] = dict(mv.get("sides") or {}, **{key: "right" if v[1] > 0 else "left"})
    return result


def main():
    pos = [a for a in sys.argv[1:] if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in sys.argv[1:] if a.startswith("--") and "=" in a)
    if len(pos) < 2:
        print(__doc__, file=sys.stderr)
        sys.exit(1)
    result_path, meas_path = pos[:2]
    default_timing = opts.get("default-onbeat")
    with open(result_path, encoding="utf-8") as f:
        result = json.load(f)
    summary, duration = {}, None
    if os.path.exists(meas_path):
        with open(meas_path, encoding="utf-8") as f:
            meas = json.load(f) or {}
        summary = meas.get("summary") or {}
        fps, n = meas.get("fps"), meas.get("totalFrames")
        if _num(fps) and fps > 0 and _num(n) and n > 0:
            duration = n / fps
    # 主ペアの立ち位置は analyze_pair の tracks.json（measurements.json の隣の measurements.tracks.json）
    tracks_path = opts.get("tracks") or re.sub(r"\.json$", ".tracks.json", meas_path)
    tracks = pair_sides.load_tracks(tracks_path)
    before = len(((result.get("routine") or {}).get("rawMoves") or (result.get("routine") or {}).get("moves") or []))
    sb = float(opts["swap-beat"]) if opts.get("swap-beat") else None   # 評価用の上書き
    (result.get("routine") or {}).pop("rowStartCount", None)   # 前回の印（moves は rawMoves から作り直す）
    normalize(result, summary, duration, default_timing, tracks, sb)
    if opts.get("row-start", str(ROW_START_COUNT)) == "5":
        reanchor_rows(result)
    apply_path(result, summary)
    after = len(((result.get("routine") or {}).get("moves") or []))
    tmp = result_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    os.replace(tmp, result_path)
    grid = (result.get("routine") or {}).get("grid")
    print(f"normalized routine: {before} -> {after} moves, grid={grid}", file=sys.stderr)


if __name__ == "__main__":
    main()
