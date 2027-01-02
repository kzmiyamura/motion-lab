"""motion_facts（測った動きの記録・仕上げの表・レポートの文）の確認。動画も骨格も使わない"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import motion_facts as mf      # noqa: E402

PER, ONE = 2.4, 2.4            # 1 拍 0.3 秒。1 は 2.4, 4.8 秒。行は 1.2〜3.6, 3.6〜6.0


def path(x):
    n = 61
    return [{"t0": 0.0, "dt": .1, "leader": {"x": [0.0] * n}, "follower": {"x": [x(i / 10) for i in range(n)]}}]


SUMMARY = {
    "danceSegments": [[1.2, 6.0]],
    "danceTurns": [
        {"t0": 2.4, "t1": 3.0, "by": "follower", "turns": .74},      # 通り抜けの向き直り
        {"t0": 2.4, "t1": 3.5, "by": "leader", "turns": 1.5},        # 男性の左 1 回転半
        {"t0": 3.9, "t1": 5.4, "by": "follower", "turns": -2.0},     # 女性の右 2 回転
        {"t0": 5.5, "t1": 5.7, "by": "leader", "turns": .2},         # 小さすぎるので書かない
    ],
    "dancePasses": [{"t": 2.7, "from": "right", "near": True, "side": "right", "dz": .3}],
    "dancePath": path(lambda t: .9 if 1.2 <= t < 2.0 else .4 if t < 2.7 else -.4),
}


def move(start, **kw):
    return {"start": start, "name": "技", "move": "other", "holdStart": "double", "holdEnd": "double", "turn": None, "leaderTurn": None, "story": {}, **kw}


class Facts(unittest.TestCase):
    def test_label_and_rotations(self):
        self.assertEqual([mf.label(t, ONE, PER) for t in (2.4, 2.55, 2.1, 3.6, 2.39)], ["1", "1&", "8", "5", "1"])
        self.assertEqual([mf.rotations(n) for n in (.1, .5, .74, 1, 1.25, 2.9)], ["¼", "½", "¾", "1", "1¼", "3"])

    def test_ids_and_turns(self):
        fs = mf.facts(SUMMARY)
        self.assertEqual([q["id"] for q in fs], ["T1", "T2", "P1", "T3"])
        self.assertEqual([mf.is_turn(q) for q in fs], [False, True, False, True])    # 通り抜けの向き直りはターンと言わない
        self.assertEqual([(q.get("dir"), q.get("over")) for q in fs if q["kind"] == "turn"], [("left", "P1"), ("left", "P1"), ("right", None)])

    def test_apart_is_an_open_break_only_while_holding(self):
        for hold, n in (("double", 1), ("none", 0)):
            out = mf.doubts(move(2.4, holdStart=hold), 0, [(2.4, 1.2, 3.6)], [], [], .3, 1.5, .5)
            self.assertEqual(sum("オープンブレイク" in x for x in out), n)

    def test_bars_cut_to_segment(self):
        rows = mf.bars(SUMMARY["danceSegments"], ONE, PER)
        self.assertEqual([tuple(round(v, 2) for v in r) for r in rows], [(2.4, 1.2, 3.6), (4.8, 3.6, 6.0)])
        # 端に残った切れ端（8 カウントの 1/4 より短い）は行にしない
        self.assertEqual(len(mf.bars([[0.9, 6.3]], ONE, PER)), 2)

    def test_record(self):
        text = mf.record(SUMMARY, ONE, PER)
        self.assertIn("### 1 = 2.40 秒の行（1.2〜3.6 秒）", text)
        self.assertIn("男性が左回りに約1½回転", text)
        self.assertIn("女性が男性の右側を通る（画面の右→左、カメラの手前）", text)
        self.assertNotIn("5.5 秒", text)
        self.assertIn("T3 3.9 秒〜5.4 秒: 女性が右回りに約2回転", mf.record(SUMMARY))     # カウントが分からない動画は秒だけ


class Table(unittest.TestCase):
    def doubts(self, *moves, hands=()):
        return [r["doubts"] for r in mf.table(SUMMARY, list(moves), hands, ONE, PER)[1]]

    def test_agreeing_rows_have_no_doubt(self):
        a = move(2.4, move="reverse_cbl", passSide="right", entryMove="open_break", leaderTurn={"direction": "left", "rotations": 1.5})
        b = move(4.8, move="right_turn", turn={"by": "follower", "direction": "right", "rotations": 2})
        self.assertEqual(self.doubts(a, b), [[], []])

    def test_differences(self):
        a = move(2.4, move="cbl", passSide="left", leaderTurn={"direction": "right", "rotations": 1.5}, holdEnd="RR")
        b = move(4.8, move="right_turn", turn={"by": "follower", "direction": "right", "rotations": 1})
        first, second = self.doubts(a, b)
        text = "\n".join(first)
        for word in ("男性の右回り1½回転が、測定に無い", "通る側が本文は男性の左側、測定（P1）は右側", "オープンブレイク", "次の行の始まりの手「両手」がつながらない"):
            self.assertIn(word, text)
        self.assertEqual(second, ["女性の右回りは、本文が1回転、測定（T3）が約2回転"])

    def test_missing_turn_and_missing_row(self):
        md, index = mf.table(SUMMARY, [move(4.8)], (), ONE, PER)
        self.assertEqual([r["start"] for r in index], [None, 4.8])
        self.assertIn("この 8 カウントの行が無い", md)
        self.assertIn("女性の右回り約2回転（T3）が、turn / leaderTurn の欄に無い", index[1]["doubts"])

    def test_hands(self):
        hands = [{"t": 1.2 + .15 * k, "links": ["RR:over"] if k > 11 else ["LR:chest", "RL:waist"], "touch": [], "sure": .9} for k in range(17)]
        a = move(2.4, move="reverse_cbl", passSide="right", entryMove="open_break", leaderTurn={"direction": "left", "rotations": 1.5}, holdEnd="LL")
        md, index = mf.table(SUMMARY, [a], hands, ONE, PER)
        self.assertIn("- 5〜2&: 男性の左手と女性の右手（胸）、男性の右手と女性の左手（腰）", md)
        self.assertEqual(index[0]["doubts"], ["終わりの手が本文は「左手どうし」、手の読み取りは「右手どうし」"])
        self.assertEqual([mf.hold_code(c) for c in ({"links": ["RR:x", "LL:x"]}, {"links": ["LR:x"], "touch": ["mR>back"]}, {"links": [], "touch": []})], ["cross", "closed", "none"])

    def test_without_count(self):
        md, index = mf.table({k: v for k, v in SUMMARY.items()}, [move(1.3), move(3.8)], (), None, None)
        self.assertEqual([r["start"] for r in index], [1.3, 3.8])
        self.assertIn("## 行 2　3.8〜6.0 秒", md)


class Report(unittest.TestCase):
    def test_text(self):
        old = "# 前の題\n\nリーダーは画面左の男性。\n古い要約。\n\n## 振付シート\n\n| x |\n\n## 詳細（根拠）\n\n### 技のタイムライン\n\n**0:01 古い行**\n\n### 根拠\n\n- 肩幅の比\n\n### この動画の特徴メモ\n\n- 音なし\n\n## 動画\n"
        rows = [move(1.2, startCount=5, name="逆CBL→男性のレフトターン1回転半", entryMove="open_break", holdEnd="RR", leaderTurn={"direction": "left", "rotations": 1.5},
                     story={"entry": "離れる。", "leader": "右側へ通す", "follower": None})]
        text = mf.report_text({"title": "題", "summaryText": "新しい要約。", "routine": {"moves": rows}}, old)
        self.assertTrue(text.startswith("# 題\n\n新しい要約。\n\nリーダーは画面左の男性。\n"))
        self.assertIn("| 1 | 0:01.2 | オープンブレイクからの逆CBL→男性のレフトターン1回転半 | 両手→右手どうし | 男 左回り1½ |", text)
        self.assertIn("**0:01.2【5-8・1-4】 オープンブレイクからの逆CBL→男性のレフトターン1回転半**\n\n離れる。男性: 右側へ通す。\n", text)
        self.assertIn("### 根拠\n\n- 肩幅の比\n", text)
        self.assertIn("- 音なし", text)
        self.assertNotIn("古い", text)

    def test_overview_of_split_video(self):
        # 分けて読んだ長い動画は、題と要約を行から数えて作る
        rows = [{"start": k, "name": "x", "move": mv} for k, mv in enumerate(["cbl", "cbl", "right_turn", "other"])]
        text = mf.report_text({"parts": 3, "title": "一部だけの題", "routine": {"moves": rows, "grid": {}}}, "# 最初の受け持ちの題\n\nリーダーは画面左。\n\n一部だけの要約\n")
        self.assertTrue(text.startswith("# ペアワーク（8 カウント × 4）\n\n多い技: CBL 2 回、女性のライトターン 1 回。\n\nリーダーは画面左。"))


class Taught(unittest.TestCase):
    S = {"danceSegments": [[0, 11]], "danceTurns": [], "dancePasses": [],
         "taught": [{"t": 4.4, "say": "オープンブレイクからの逆CBL"}, {"say": "後半はスローの解説"}]}

    def test_record_and_table_show_what_a_person_confirmed(self):
        text = mf.record(self.S, 1.3, 2.6)
        self.assertTrue(text.startswith(mf.TAUGHT))                     # 分けて読む動画でも全員に渡る所（最初の行の見出しより前）
        self.assertLess(text.index("4.4 秒のあたり: オープンブレイクからの逆CBL"), text.index("### 1 ="))
        self.assertIn("後半はスローの解説", text)
        md, index = mf.table(self.S, [{"start": 1.3}, {"start": 3.9}], (), 1.3, 2.6)
        rows = md.split("## 行 ")
        self.assertIn("後半はスローの解説", rows[0])
        self.assertEqual([i for i, r in enumerate(rows) if "オープンブレイクからの逆CBL" in r], [2])

    def test_nothing_taught_changes_nothing(self):
        self.assertNotIn(mf.TAUGHT, mf.record({**self.S, "taught": []}, 1.3, 2.6))


if __name__ == "__main__":
    unittest.main()
