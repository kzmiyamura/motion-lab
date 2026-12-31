"""行の頭をカウント 5 にする（5-6-7-8-1-2-3-4）: normalize_routine.reanchor_rows と make_move_frames の数え方"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import make_move_frames as mmf  # noqa: E402
from normalize_routine import normalize, reanchor_rows, swap_steps, template_steps, template_steps_from5  # noqa: E402

BEAT = 0.3
PERIOD = BEAT * 8


def routine(starts, move="cbl", timing="on2", phase=1.0):
    moves = [{"start": s, "move": move, "counts": 8, "steps": template_steps({"move": move}, timing),
              "stepsSource": "template"} for s in starts]
    return {"routine": {"timing": timing, "moves": moves,
                        "grid": {"unitSec": PERIOD, "beatSec": BEAT, "phaseSec": phase % PERIOD}}}


class ReanchorTest(unittest.TestCase):
    def test_rows_start_4_beats_earlier_at_count_5(self):
        res = routine([PERIOD + 1.0, 2 * PERIOD + 1.0, 3 * PERIOD + 1.0])
        reanchor_rows(res)
        mv = res["routine"]["moves"]
        for k, m in enumerate(mv):
            self.assertAlmostEqual(m["start"], (k + 1) * PERIOD + 1.0 - 4 * BEAT, places=2)
            self.assertEqual(m["startCount"], 5)
        self.assertEqual(res["routine"]["rowStartCount"], 5)
        # カウント 1 の時刻（格子）は変えない: 行の頭 + 4 拍 = 元の頭
        self.assertAlmostEqual(res["routine"]["grid"]["phaseSec"], 1.0 % PERIOD)

    def test_clipped_first_row_gets_count_at_zero_seconds(self):
        # 最初の頭（カウント 1）が 0.86 秒 → 4 拍前は負。0 秒に切り詰め、そこは 0.86 の 2.87 拍前 = カウント 6
        res = routine([0.86, 0.86 + PERIOD], phase=0.86)
        reanchor_rows(res)
        m0 = res["routine"]["moves"][0]
        self.assertEqual(m0["start"], 0)
        self.assertEqual(m0["startCount"], ((round((0 - 0.86) / BEAT)) % 8) + 1)
        self.assertEqual(res["routine"]["moves"][1]["startCount"], 5)

    def test_provisional_grid_keeps_the_start_read_from_video(self):
        # カウントが当て推量の動画では 4 拍前へ出さない（前の技の映像に重なる）
        res = routine([2.2, 4.7])
        res["routine"]["grid"]["provisional"] = True
        for m, s in zip(res["routine"]["moves"], (2.9, 5.4)):
            m["claudeStart"] = s
        reanchor_rows(res)
        reanchor_rows(res)   # 2 回目も動かさない
        mv = res["routine"]["moves"]
        self.assertEqual([m["start"] for m in mv], [2.9, 5.4])
        self.assertEqual([m["startCount"] for m in mv], [1, 1])
        self.assertEqual([s["count"] for s in mv[0]["steps"]], ["1-2-3", "5-6-7"])

    def test_idempotent_flag_and_other_start_count_is_noop(self):
        res = routine([PERIOD + 1.0])
        reanchor_rows(res)
        s = res["routine"]["moves"][0]["start"]
        reanchor_rows(res)   # 2 回目は動かさない
        self.assertEqual(res["routine"]["moves"][0]["start"], s)
        res2 = routine([PERIOD + 1.0])
        reanchor_rows(res2, start_count=1)
        self.assertNotIn("startCount", res2["routine"]["moves"][0])

    def test_steps_are_in_5_to_4_order(self):
        res = routine([PERIOD + 1.0])
        reanchor_rows(res)
        steps = res["routine"]["moves"][0]["steps"]
        self.assertEqual([s["count"] for s in steps], ["5-6-7", "1-2-3"])
        self.assertIn("5で向き直り", steps[0]["leader"])
        self.assertIn("2で", steps[1]["follower"])
        # claude の steps は 2 行を入れ替えるだけ
        a = {"count": "1-2-3", "leader": "x", "follower": "y"}
        b = {"count": "5-6-7", "leader": "p", "follower": "q"}
        self.assertEqual(swap_steps([a, b]), [b, a])
        self.assertEqual(swap_steps([b]), [b])

    def test_template_from5_for_every_on2_move_has_two_rows_or_one(self):
        for move in ("basic", "cbl", "cbl_inside_turn", "cbl_outside_turn", "reverse_cbl", "right_turn", "left_turn",
                     "copa", "wrap", "dip", "shadow", "hand_change"):
            st = template_steps_from5({"move": move, "turn": {"direction": "right" if move == "right_turn" else "left"}}, "on2")
            self.assertTrue(st, move)
            if len(st) == 2:
                self.assertEqual([s["count"] for s in st], ["5-6-7", "1-2-3"], move)

    def test_cbl_row_holds_step_in_then_crossing(self):
        # CBL: 5-6 の踏み込み → 1-2-3 で通過・½ 回る（1 つの技が 1 行）
        st = template_steps_from5({"move": "cbl", "passSide": "left"}, "on2")
        self.assertIn("6で前へ", st[0]["leader"])
        self.assertIn("男の左側を通り", st[1]["follower"])

    def test_normalize_output_is_unchanged_without_reanchor(self):
        # normalize() 自体は従来の 1-8（行の頭 = カウント 1）。5 始まりにするのは CLI の reanchor_rows
        res = {"routine": {"timing": "on2", "moves": [{"start": 1.0, "move": "basic", "counts": 8}]}}
        normalize(res, {}, duration=10)
        self.assertNotIn("startCount", res["routine"]["moves"][0])


class CountOfTest(unittest.TestCase):
    def test_count_of_with_start_count(self):
        t0 = 2.0
        self.assertEqual(mmf.count_of(t0, t0, BEAT, 8), 1)                 # 従来
        self.assertEqual(mmf.count_of(t0, t0, BEAT, 8, 5), 5)
        self.assertEqual(mmf.count_of(t0 + BEAT, t0, BEAT, 8, 5), 6)       # 男の左足の踏み込み
        self.assertEqual(mmf.count_of(t0 + 3 * BEAT, t0, BEAT, 8, 5), 8)
        self.assertEqual(mmf.count_of(t0 + 4 * BEAT, t0, BEAT, 8, 5), 1)
        self.assertEqual(mmf.count_of(t0 + 7 * BEAT, t0, BEAT, 8, 5), 4)
        self.assertEqual(mmf.start_count_of({"startCount": 5}), 5)
        self.assertEqual(mmf.start_count_of({}), 1)

    def test_flip_counts_run_5_to_4_and_6_is_left_foot(self):
        mv = {"move": "cbl", "startCount": 5}
        t0, t1 = 2.0, 2.0 + 8 * BEAT
        out = mmf.flip_times(t0, t1, BEAT, 8, [], mmf.start_count_of(mv))
        beat_frames = [o for o in out if not o[4]]    # 拍のコマ（half でない）
        self.assertEqual([o[1] for o in beat_frames][:8], [5, 6, 7, 8, 1, 2, 3, 4])
        self.assertEqual(mmf.flip_label(mv, 6, ""), "男 左足")


if __name__ == "__main__":
    unittest.main()
