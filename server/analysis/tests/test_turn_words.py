"""表の「回転」の欄"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from motion_facts import turn_words      # noqa: E402


def t(by, d, n):
    return {"by": by, "direction": d, "rotations": n}


class TurnWords(unittest.TestCase):
    def test_plain(self):
        self.assertEqual(turn_words({}), "—")
        self.assertEqual(turn_words({"turn": t("follower", "left", 1.5), "leaderTurn": {"direction": "right", "rotations": 1}}), "女 左回り1½／男 右回り1")
        self.assertEqual(turn_words({"turn": t("both", "left", 1), "leaderTurn": {"direction": "left", "rotations": 1}}), "2人 左回り1")
        self.assertEqual(turn_words({"turn": t("both", "left", 1)}), "2人 左回り1")

    def test_both_turn_but_not_the_same_number(self):
        self.assertEqual(turn_words({"turn": t("both", "left", 3), "leaderTurn": {"direction": "left", "rotations": 1.5}}), "女 左回り3／男 左回り1½")

    def test_leader_turns_both_ways_in_one_row(self):
        mv = {"name": "男性のレフトターン→男性のライトターン", "leaderTurn": {"direction": "left", "rotations": 1}}
        self.assertEqual(turn_words(mv), "男 左回り1→右回り1")
        mv["leaderTurn"]["direction"] = "right"
        self.assertEqual(turn_words(mv), "男 左回り1→右回り1")
        mv["name"] = "男性のライトターン→女性のライトターン"
        self.assertEqual(turn_words(mv), "男 右回り1")


if __name__ == "__main__":
    unittest.main()
