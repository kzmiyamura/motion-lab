#!/usr/bin/env python3
"""
手のつなぎを読むための、上半身だけの大きな写真。8 カウントを 2 枚（5〜8 と 1〜4）、半拍ごとに 8 コマ。
手首には骨格から取った印を付ける（男 = 水色の四角、女 = 桃色の丸、L / R = 本人の左 / 右）。
印は手がかりで、背中向きや重なりでは左右が逆・別の場所のことがある（読む側が腕をたどって確かめる）。

Usage: python make_hand_sheets.py <video> <foot.npz> <tracks.json> <out_dir> --count1=秒 --period=秒 [--from=秒 --to=秒]
出力: hand_01a.jpg（5〜8）hand_01b.jpg（1〜4）… と index.json
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_line as cl                        # noqa: E402
import dance_track as dt                       # noqa: E402
from make_flow_sheets import plan              # noqa: E402

SIZE, COLS = 470, 4
MARK = {(0, dt.L_WRI): "L", (0, dt.R_WRI): "R", (1, dt.L_WRI): "L", (1, dt.R_WRI): "R"}
COLOR = ((255, 220, 0), (200, 90, 255))        # 男 = 水色、女 = 桃色（BGR）


def frame_box(P, T, t):
    """その時刻の前後で、2 人の頭と手と腰が全部入る正方形"""
    near = np.abs(T - t) < .12
    q = P[near][:, :, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]].reshape(-1, 3)
    q = q[np.nan_to_num(q[:, 2]) > .3][:, :2]
    if len(q) < 8:
        return None
    (x0, y0), (x1, y1) = np.percentile(q, 1, 0), np.percentile(q, 99, 0)
    s = max(x1 - x0, y1 - y0) * 1.16
    return (x0 + x1) / 2, (y0 + y1) / 2, max(s, 1)


def main(video, npz, tracks, out, count1, period, use=None):
    T, P, _, (lo, hi) = dt.people(npz, tracks, use)
    cells, _ = plan([(lo, hi)], count1, period)
    img = [np.zeros((SIZE, SIZE, 3), np.uint8) for _ in cells]
    todo = [i for i, c in enumerate(cells) if c[1] is not None]
    cap = cv2.VideoCapture(video)
    if lo > 1:
        cap.set(cv2.CAP_PROP_POS_MSEC, (lo - .6) * 1000)
    while todo and cap.grab():
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if t < cells[todo[0]][0] - .008:
            continue
        f = cap.retrieve()[1]
        box = frame_box(P, T, t)
        if box is None:
            g, k, ox, oy = np.zeros((SIZE, SIZE, 3), np.uint8), 1.0, 0.0, 0.0
        else:
            k = SIZE / box[2]
            ox, oy = SIZE / 2 - box[0] * k, SIZE / 2 - box[1] * k
            g = cv2.warpAffine(f, np.float32([[k, 0, ox], [0, k, oy]]), (SIZE, SIZE), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
            j = int(np.argmin(np.abs(T - t)))
            for (p, a), s in MARK.items():
                x, y, c = P[j, p, a]
                if not np.isfinite(x) or c < .3 or abs(T[j] - t) > .04:
                    continue
                x, y = int(x * k + ox), int(y * k + oy)
                cv2.rectangle(g, (x - 5, y - 5), (x + 5, y + 5), COLOR[p], 2) if p == 0 else cv2.circle(g, (x, y), 6, COLOR[p], 2)
                dx = -24 if s == "R" else 12
                cv2.putText(g, s, (x + dx, y - 8), 0, .62, (0, 0, 0), 4, cv2.LINE_AA)
                cv2.putText(g, s, (x + dx, y - 8), 0, .62, COLOR[p], 2, cv2.LINE_AA)
        while todo and cells[todo[0]][0] <= t + .008:
            i = todo.pop(0)
            z = g.copy()
            lab = cells[i][1]
            cv2.rectangle(z, (0, 0), (14 + 13 * len(lab), 30), (0, 0, 0), -1)
            cv2.putText(z, lab, (6, 23), 0, .68, (0, 255, 255), 2)
            img[i] = z
    os.makedirs(out, exist_ok=True)
    index, n = [], COLS * 2
    for s in range(0, len(cells), n):
        part = [c for c in cells[s:s + n] if c[1] is not None]
        if not part:
            continue
        name = f"hand_{s // 16 + 1:02d}{'ab'[s // n % 2]}.jpg"
        z = img[s:s + n]
        z += [np.zeros((SIZE, SIZE, 3), np.uint8)] * (n - len(z))           # カウントが無い動画の最後の 1 枚は、コマが半端に余る
        cv2.imwrite(os.path.join(out, name), np.vstack([np.hstack(z[:COLS]), np.hstack(z[COLS:])]), [cv2.IMWRITE_JPEG_QUALITY, 88])
        index.append({"file": name, "row": s // 16 + 1, "cells": [{"c": c[1].split()[0], "t": round(float(c[0]), 2)} for c in part]})
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"count1Sec": count1, "period8Sec": period, "parts": cl.dump(count1, period), "sheets": index}, fh, ensure_ascii=False, indent=1)
    return index


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = {k: float(v) for k, v in (x[2:].split("=") for x in sys.argv[1:] if x.startswith("--"))}
    r = main(*a[:4], o["count1"], o["period"], (o["from"], o["to"]) if "from" in o and "to" in o else None)
    print(len(r), "枚", a[3])
