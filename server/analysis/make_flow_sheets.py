#!/usr/bin/env python3
"""
動画を頭から終わりまで「続けて見る」ための一覧画像。検出した技の前後だけを切り出す make_strips.py と違い、隙間が無い。

- カウントが分かっている動画: 8 カウントを 2 段 16 コマ（半拍ごと）で、男性の踏み込みの 5 から 4 まで並べる（1 枚に 8 カウント 2 つ）。
  同じカウントがいつも同じ列に来るので、どのカウントで何をしたかが読める。各コマに「カウント・秒」を書く
- 分からない動画: 0.1 秒ごとに 1 枚 32 コマ。各コマに秒だけを書く（カウントは書かない）
- 踊りの区間（scene.py）が分かれば、その中だけを並べる（一時停止・操作画面・頭に戻った後を見せない）

2 人の周りを切り抜く（骨格の位置から）。Usage:
  python make_flow_sheets.py <video> <foot.npz> <tracks.json> <out_dir> [--count1=秒 --period=秒]
出力: flow_01.jpg … と index.json（各枚の from / to / 8 カウントの頭）
"""
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_line as cl      # noqa: E402
import count_moves as cm    # noqa: E402

CW, CH, COLS, ROWS = 236, 328, 8, 4
LABEL = ["5", "5&", "6", "6&", "7", "7&", "8", "8&", "1", "1&", "2", "2&", "3", "3&", "4", "4&"]


def plan(segs, count1=None, period=None, step=0.1, main=None):
    """コマの予定 [(時刻, 文字)] と、8 カウントの頭（5 の時刻）。区間の外の時刻は None の文字で埋める。
    カウントを書くのは 1 を当てた区間（いちばん長いもの）だけ。ほかの区間は秒だけ"""
    if count1 is None or not period:
        return [(float(t), f"{t:.1f}") for a, b in segs for t in np.arange(a, b, step)], []
    main = main or max(segs, key=lambda s: s[1] - s[0])
    if getattr(count1, "parts", ()):                       # 途中で 4 拍足した動画: 線ごとに作ってつなぐ（境目の段は途中で終わる）
        cells, heads = [], []
        for a, b, o, p in cl.parts(count1, period):
            part = cl.clip(segs, a, b)
            if part:
                c, h = plan(part, o, p, step, (max(main[0], a), min(main[1], b)))
                cells, heads = cells + c, heads + h
        return cells, heads
    five = count1 - period / 2
    five -= np.ceil((five - segs[0][0]) / period) * period
    cells, heads = [], []
    while five < segs[-1][1]:
        row = []
        for i, lab in enumerate(LABEL):
            t = five + i * period / 16
            on = next((s for s in segs if s[0] <= t < s[1]), None)
            row.append((t, None if on is None else f"{lab}  {t:.1f}" if on == main else f"{t:.1f}"))
        if any(c[1] for c in row):
            heads.append(round(float(five), 2))
            cells += row
        five += period
    return cells, heads


def crop(frame, pts):
    h, w = frame.shape[:2]
    if not len(pts):
        pts = np.array([[0, 0], [w, h]], float)
    (x0, y0), (x1, y1) = np.percentile(pts, 1, 0), np.percentile(pts, 99, 0)
    H = max((y1 - y0) * 1.3, 1)
    W = max(x1 - x0 + H * .16, H * CW / CH)
    H = W * CH / CW
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2 - H * .02
    return cv2.warpAffine(frame, np.float32([[CW / W, 0, CW / 2 - cx * CW / W], [0, CH / H, CH / 2 - cy * CH / H]]), (CW, CH))


def main(video, npz, tracks, out, count1=None, period=None, segs=None):
    m = cm.moves(npz, tracks)
    T, K, asg = m["T"], m["K"], m["asg"]
    cap = cv2.VideoCapture(video)
    segs = [(max(0.0, a), min(b, float(T[-1]))) for a, b in segs or [(0.0, float(T[-1]))]]
    cells, heads = plan(segs, count1, period)
    img = [np.zeros((CH, CW, 3), np.uint8) for _ in cells]
    todo = [i for i, c in enumerate(cells) if c[1] is not None]
    while todo and cap.grab():
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if t < cells[todo[0]][0] - .008:
            continue
        f, pts = cap.retrieve()[1], []
        for i in np.where(np.abs(T - t) < .5)[0]:
            for p in (0, 1):
                if asg[i, p] >= 0:
                    q = K[i, asg[i, p]]
                    pts.append(q[q[:, 2] > .3][:, :2])
        g = crop(f, np.concatenate(pts) if pts else [])
        while todo and cells[todo[0]][0] <= t + .008:
            i = todo.pop(0)
            z = g.copy()
            lab = cells[i][1]
            cv2.rectangle(z, (0, 0), (12 + 12 * len(lab), 26), (0, 0, 0), -1)
            cv2.putText(z, lab, (5, 20), 0, .6, (0, 255, 255), 2)
            img[i] = z
    os.makedirs(out, exist_ok=True)
    n, index = COLS * ROWS, []
    for s in range(0, len(img), n):
        z = img[s:s + n] + [np.zeros((CH, CW, 3), np.uint8)] * max(0, s + n - len(img))
        name = f"flow_{s // n + 1:02d}.jpg"
        cv2.imwrite(os.path.join(out, name), np.vstack([np.hstack(z[i:i + COLS]) for i in range(0, n, COLS)]), [cv2.IMWRITE_JPEG_QUALITY, 86])
        part = [c for c in cells[s:s + n] if c[1] is not None]
        if part:
            index.append({"file": name, "from": round(float(part[0][0]), 2), "to": round(float(part[-1][0]), 2), "bars5": heads[s // 16:s // 16 + 2]})
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"count1Sec": count1, "period8Sec": period, "parts": cl.dump(count1, period), "segments": [[round(x, 2) for x in s] for s in segs], "sheets": index},
                  fh, ensure_ascii=False, indent=1)
    return index


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = dict(x[2:].split("=") for x in sys.argv[1:] if x.startswith("--"))
    r = main(*a[:4], *(float(o[k]) if k in o else None for k in ("count1", "period")))
    print(len(r), "枚", a[3])
