#!/usr/bin/env python3
"""
足の動きからカウントを出す（count_estimate.py）ための、細かい骨格の抽出。

analyze_pair.py の骨格は約 10fps で、足が着く瞬間（±0.05 秒）には粗い。ここでは動画のほぼ全コマ
（FOOT_FPS 以上になるように間引く）で YOLO-pose を回し、画面に写っている大きい人から MAX_PERSONS 人の
17 点と、背景の動き（カメラの揺れ・パン）の相似変換を保存する。誰が男で誰が女かは foot_signal.py が
analyze_pair の tracks.json（pid・leaderPid）に合わせて決める。

時刻は frame_time.FrameClock（解析・正解表・ブラウザと同じ時計）。
保存済みの解析結果は読むだけで、書き換えない。

Usage: python foot_extract.py <video> <yolo_model> <out.npz> [--fps=30] [--threads=2] [--max-sec=0] [--low-priority]
"""
import os
import sys
import time

FOOT_FPS = 30.0
MAX_PERSONS = 6
CAM_W = 480           # カメラの動きを測る縮小画像の幅
BOX_CONF = 0.25


def camera_step(cv2, np, g0, g1, boxes):
    """背景の特徴点で g0 → g1 の相似変換（縮小画像の座標、2x3）を返す。取れなければ None。
    boxes = 人の枠（縮小画像の座標）。人の上の点は使わない"""
    mask = np.full(g0.shape, 255, np.uint8)
    for x0, y0, x1, y1 in boxes:
        mask[max(0, int(y0) - 4):int(y1) + 4, max(0, int(x0) - 4):int(x1) + 4] = 0
    p0 = cv2.goodFeaturesToTrack(g0, 200, 0.01, 7, mask=mask)
    if p0 is None or len(p0) < 12:
        return None
    p1, st, _ = cv2.calcOpticalFlowPyrLK(g0, g1, p0, None, winSize=(21, 21), maxLevel=3)
    ok = st.ravel() == 1
    a, b = p0.reshape(-1, 2)[ok], p1.reshape(-1, 2)[ok]
    if len(a) < 12:
        return None
    # 画面録画のボタン・文字は動かない。背景が動いているコマでは、止まっている点を外してから当てる
    d = np.linalg.norm(b - a, axis=1)
    if np.median(d) > 0.6:
        keep = d > 0.15
        if keep.sum() >= 12:
            a, b = a[keep], b[keep]
    m, inl = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=1.0)
    return m if m is not None and inl is not None and inl.sum() >= 10 else None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    opt = dict(a[2:].split("=", 1) if "=" in a else (a[2:], "1") for a in sys.argv[1:] if a.startswith("--"))
    video, model_path, out = args
    if "low-priority" in opt and os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        k.GetCurrentProcess.restype = ctypes.c_void_p
        k.SetPriorityClass(ctypes.c_void_p(k.GetCurrentProcess()), 0x4000)   # BELOW_NORMAL
    import cv2
    import numpy as np
    import torch
    from ultralytics import YOLO
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import frame_time

    torch.set_num_threads(int(opt.get("threads", 2)))
    cv2.setNumThreads(1)
    model = YOLO(model_path)
    cap = cv2.VideoCapture(video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    clock = frame_time.FrameClock.from_video(video, fps)
    step = max(1, int(fps / float(opt.get("fps", FOOT_FPS)) + 0.02))
    max_sec = float(opt.get("max-sec", 0))
    W, H = int(cap.get(3)), int(cap.get(4))
    scale = CAM_W / W
    ts, kps, boxes, cams, cam_ok = [], [], [], [], []
    prev = None
    prev_boxes = []
    i = -1
    t0 = time.time()
    while cap.grab():
        i += 1
        if i % step:
            continue
        t = clock.time(i)
        if max_sec and t > max_sec:
            break
        ok, frame = cap.retrieve()
        if not ok:
            break
        res = model(frame, verbose=False, conf=BOX_CONF)[0]
        K = np.full((MAX_PERSONS, 17, 3), np.nan, np.float32)
        B = np.full((MAX_PERSONS, 4), np.nan, np.float32)
        if res.keypoints is not None and res.boxes is not None and len(res.boxes):
            b = res.boxes.xyxy.cpu().numpy()
            xy = res.keypoints.xy.cpu().numpy()
            cf = res.keypoints.conf
            cf = cf.cpu().numpy() if cf is not None else np.zeros(xy.shape[:2])
            order = np.argsort(-(b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1]))[:MAX_PERSONS]
            for n, j in enumerate(order):
                K[n, :, :2] = xy[j]
                K[n, :, 2] = cf[j]
                B[n] = b[j]
        gray = cv2.cvtColor(cv2.resize(frame, (CAM_W, int(H * scale)), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        cur_boxes = [x * scale for x in B if np.isfinite(x[0])]
        m = camera_step(cv2, np, prev, gray, prev_boxes) if prev is not None else None
        cam_ok.append(m is not None)
        m = np.array([[1, 0, 0], [0, 1, 0]], float) if m is None else m.copy()
        m[:, 2] /= scale                        # 平行移動を元の画素に戻す
        cams.append(m)
        ts.append(t)
        kps.append(K)
        boxes.append(B)
        prev, prev_boxes = gray, cur_boxes
        if len(ts) % 300 == 0:
            print(f"{os.path.basename(out)} t={t:.1f} {len(ts)} frames {(time.time() - t0) / len(ts) * 1000:.0f} ms/frame", flush=True)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    np.savez_compressed(out, t=np.array(ts), kps=np.array(kps), boxes=np.array(boxes), cam=np.array(cams),
                        cam_ok=np.array(cam_ok), size=np.array([W, H]), fps=np.array([fps, fps / step]))
    print(f"DONE {out} frames={len(ts)} fps={fps / step:.1f} cam_ok={np.mean(cam_ok):.2f} {time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
