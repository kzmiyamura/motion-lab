import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import {
  countAt, fmtRotations, holdLabel, moveFramesPending, parseChoreoSheet, parseMoveFrames, passLabel,
  dancerTurnName, diagramFor, leaderTurnLabel, reportSummary, rowTurnLabel, startPosLabel, turnKind, turnLabel, TURN_LEGEND,
} from '../engine/choreoSheet';

vi.mock('../engine/homeServer', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../engine/homeServer')>();
  return { ...orig, getJobDetail: vi.fn() };
});

import { getJobDetail } from '../engine/homeServer';
import { rowCounts } from '../engine/flipView';
import { ReportModal } from '../components/ReportModal';

const JOB_ID = 'job-1';
const BASE = 'https://home.example';
const INDEX_URL = `${BASE}/analysis-output/${JOB_ID}/out/move_frames/index.json`;

const RESULT = {
  leader: { side: 'right', confidence: 0.9, basis: 'keyframe' },
  style: { onBeat: 'on1', confidence: 0.7, basis: 'measurement' },
  routine: {
    timing: 'on1',
    bpm: 96,
    moves: [
      {
        start: 0, counts: 8, move: 'basic', name: 'ベーシック', holdStart: 'LR', holdEnd: 'LR', passSide: null, turn: null, evidence: 'seen', confidence: 0.8,
        steps: [{ count: '1-2-3', leader: '前へ', follower: '後ろへ' }, { count: '5-6-7', leader: '後ろへ', follower: '前へ' }],
      },
      { start: 5, counts: 8, move: 'cbl', name: 'CBL', holdStart: 'LR', holdEnd: 'LR', passSide: 'left', turn: { by: 'follower', direction: 'left', rotations: 0.5 }, evidence: 'seen', confidence: 0.7 },
      {
        start: 14.2, counts: 8, move: 'cbl_inside_turn', name: 'CBL＋インサイドターン?', holdStart: 'LR', holdEnd: 'RR', passSide: 'left', turn: { by: 'follower', direction: 'left', rotations: 1.5 }, evidence: 'inferred', confidence: 0.4,
        steps: [
          { count: '1-2-3', leader: '左へ開き手を上げる', follower: '前へ' },
          { count: '5-6-7', leader: '頭上で回す', follower: '左回り1½' },
          { count: '1-2-3', leader: '3行目は出さない', follower: 'x' },
        ],
      },
      { start: 19.4, counts: 16, move: 'right_turn', holdStart: null, holdEnd: null, passSide: null, turn: { by: 'follower', direction: 'right', rotations: 1 }, evidence: 'seen', confidence: 0.3 },
    ],
  },
};

const REPORT_MD = [
  '# サルサ解析',
  '',
  '右の男性（黒シャツ）がリーダー。On1・BPM 96。',
  'ベーシックから CBL 系を中心に回す流れ。',
  '',
  '## 振付シート',
  '',
  '| # | 時刻 | カウント | 技 | 手 | 回転 |',
  '|---|---|---|---|---|---|',
  '| 1 | 0:00 | 1-8 | ベーシック | 男左×女右 | — |',
  '',
  '## 詳細（根拠）',
  '',
  '### 根拠',
  '- 詳しい根拠の文章',
].join('\n');

describe('choreoSheet（純関数）', () => {
  it('手・回転・通る側は記号でなく普通の言葉', () => {
    expect(fmtRotations(1.5)).toBe('1½');
    expect(fmtRotations(0.5)).toBe('½');
    expect(fmtRotations(2)).toBe('2');
    expect(holdLabel('RR', 'RR')).toBe('右手同士');
    expect(holdLabel('LR', 'LR')).toBe('男の左手×女の右手');
    expect(holdLabel('LL', 'RR')).toBe('左手同士 → 右手同士');
    expect(holdLabel('LR', 'none')).toBe('男の左手×女の右手 → 手を離す');
    expect(holdLabel('none', 'none')).toBe('手を離す');
    expect(holdLabel(null, null)).toBeNull();
    expect(turnLabel({ by: 'follower', direction: 'left', rotations: 1.5 })).toBe('女: レフトターン1½回転（反時計回り）');
    expect(turnLabel({ by: 'leader', direction: 'right', rotations: 1 })).toBe('男: ライトターン1回転（時計回り）');
    expect(turnLabel({ by: 'follower', direction: null, rotations: 2 })).toBe('女: ターン2回転');
    expect(turnLabel(null)).toBeNull();
    expect(passLabel('left')).toBe('女が男の左側を通る');
  });

  it('女性のターンは向きだけでインサイド（左回り）/アウトサイド（右回り）、つなぐ手は関係ない', () => {
    const left = { by: 'follower' as const, direction: 'left' as const, rotations: 1 };
    const right = { by: 'follower' as const, direction: 'right' as const, rotations: 2 };
    expect(turnKind(left, 'LR')).toBe('inside');
    expect(turnKind(right, 'RR')).toBe('outside');
    // 女性の左手でつないでいても同じ（手で逆にしない）
    expect(turnKind(right, 'RL')).toBe('outside');
    expect(turnKind(left, 'LL')).toBe('inside');
    expect(turnKind(left, 'double')).toBe('inside');
    expect(turnKind(left, null, null)).toBe('inside');
    // 男性のターンは決めない。古いサーバーが手で逆にして付けた kind より向きを優先
    expect(turnKind({ ...left, by: 'leader' }, 'LR')).toBeNull();
    expect(turnKind({ ...left, kind: 'outside' }, 'LL')).toBe('inside');
    // 向きが分からなければサーバーの kind
    expect(turnKind({ by: 'follower', direction: null, kind: 'outside' })).toBe('outside');
    expect(turnKind({ by: 'follower', direction: null })).toBeNull();
    expect(turnLabel(right, 'right_turn')).toBe('女: ライトターン2回転（時計回り）');
    expect(turnLabel(right, 'cbl_outside_turn')).toBe('女: アウトサイドターン2回転（時計回り）');
    expect(turnLabel({ by: 'leader', direction: 'right', rotations: 1 })).toBe('男: ライトターン1回転（時計回り）');
    expect(TURN_LEGEND).toContain('ライトターン＝回る人自身の右回り（上から見て時計回り）');
    expect(TURN_LEGEND).toContain('左回り＝インサイド');
    expect(passLabel('left', { followerStart: 'right', followerEnd: 'left' })).toBe('女が男の左側を通る（画面右→左）');
    expect(passLabel(null, { followerStart: 'right', followerEnd: 'left' })).toBe('女が反対側へ（画面右→左）');
  });

  it('上から見た図の材料（立ち位置・通り道・回る向き・手）', () => {
    const d = diagramFor({
      move: 'cbl_inside_turn', passSide: 'left', holdStart: 'LR', holdEnd: 'LR',
      turn: { by: 'follower', direction: 'left', rotations: 1 },
      sides: { followerStart: 'right', followerEnd: 'left', swapAt: [2.08] },
    })!;
    expect(d).toMatchObject({
      followerStart: 'right', followerEnd: 'left', pass: 'left', hold: 'LR',
      turn: { by: 'follower', direction: 'left', rotations: 1, kind: 'inside' },
    });
    expect(d.caption).toBe('女が男の左側を通る（画面右→左） ／ 女: インサイドターン1回転（反時計回り）');
    // 何も起きない技は図を出さない
    expect(diagramFor({ move: 'basic', holdStart: 'LR' })).toBeNull();
  });

  it('result.json から行を作る', () => {
    const s = parseChoreoSheet(JSON.stringify(RESULT))!;
    expect(s.header).toEqual(['On1', 'BPM 96', '男＝右スタート']);
    expect(s.beatSec).toBeCloseTo(0.625);
    expect(s.rows).toHaveLength(4);
    expect(s.rows[2]).toMatchObject({
      no: 3, time: '0:14', counts: '1-8', name: 'CBL＋インサイドターン（1回転半）', title: '男の左手×女の右手で CBL＋インサイドターン（1回転半）', endHand: '終わり：右手同士', start: 14.2, end: 19.4,
      hold: '男の左手×女の右手 → 右手同士', turn: '女: インサイドターン1½回転（反時計回り）', pass: '女が男の左側を通る', uncertain: true,
    });
    // steps は最大2行
    expect(s.rows[2].steps).toEqual([
      { count: '1-2-3', leader: '左へ開き手を上げる', follower: '前へ' },
      { count: '5-6-7', leader: '頭上で回す', follower: '左回り1½' },
    ]);
    expect(s.rows[1].steps).toEqual([]);
    expect(s.rows[0].uncertain).toBe(false);
    // name 省略時は技の語彙から。confidence が低い行は「?」。最後の行の終わりは counts × 拍
    expect(s.rows[3]).toMatchObject({ name: 'ライトターン', title: 'ライトターン', counts: '1-16', turn: '女: ライトターン1回転（時計回り）', uncertain: true, hold: null });
    expect(s.rows[3].end).toBeCloseTo(19.4 + 16 * 0.625);
  });

  it('立ち位置（画面の左右）: 見えた側 > 前の終わり（通過で反対へ）> 男の側の反対', () => {
    const s = parseChoreoSheet(JSON.stringify(RESULT))!;
    expect(s.rows.map(r => r.startPos)).toEqual(['右', '右', '左', '右'].map(s => `立ち位置：男が${s}`));
    const seen = parseChoreoSheet(JSON.stringify({ routine: { moves: [
      { start: 0, move: 'basic', sides: { followerStart: 'right', followerEnd: 'right' } },
      { start: 3, move: 'right_turn', turn: { by: 'follower', direction: 'right', rotations: 2 } },
      { start: 6, move: 'basic', sides: { followerStart: 'left', followerEnd: 'left' } },
    ] } }))!;
    expect(seen.rows.map(r => r.startPos)).toEqual(['左', '左', '右'].map(s => `立ち位置：男が${s}`));
    // 何も分からなければ出さない
    expect(parseChoreoSheet(JSON.stringify({ routine: { moves: [{ start: 0, move: 'basic' }] } }))!.rows[0].startPos).toBeNull();
    expect(startPosLabel('left')).toBe('立ち位置：男が右');
  });

  it('回る技の名前はダンサーの言い方（ライト = 回る人自身の右 = 時計回り）', () => {
    const f = (dir: string, n: number) => ({ by: 'follower' as const, direction: dir as 'left' | 'right', rotations: n });
    expect(dancerTurnName({ move: 'right_turn', turn: f('right', 2) })).toBe('ライトターン×2');
    expect(dancerTurnName({ move: 'left_turn', turn: f('left', 1) })).toBe('レフトターン');
    expect(dancerTurnName({ move: 'inside_turn', turn: f('left', 1.5) })).toBe('レフトターン×1½');
    expect(dancerTurnName({ move: 'leader_turn', turn: { by: 'leader', direction: 'right', rotations: 1 } })).toBe('男のライトターン');
    expect(dancerTurnName({ move: 'cbl_outside_turn', turn: f('right', 1.5) })).toBe('CBL＋アウトサイドターン×1½');
    // 向きが分からない・回らない技は元の名前のまま
    expect(dancerTurnName({ move: 'right_turn', turn: { by: 'follower', direction: null, rotations: 1 } })).toBeNull();
    expect(dancerTurnName({ move: 'cbl', turn: f('left', 0.5) })).toBeNull();
    expect(dancerTurnName({ move: 'basic', turn: null })).toBeNull();
  });

  it('動きから推定したテンポは「推定」と書き、格子の拍を使う', () => {
    const s = parseChoreoSheet(JSON.stringify({
      routine: { timing: 'unclear', bpm: 195, bpmSource: 'routine', grid: { beatSec: 0.3076 }, moves: [{ start: 0, move: 'basic' }] },
    }))!;
    // On1/On2 が決まっていない（unclear）ときは既定の On2
    expect(s.header).toEqual(['On2', 'テンポ≈195（推定）']);
    expect(s.beatSec).toBe(0.3076);
  });

  it('位相が暫定（grid.provisional）なら、当て推量のカウントは出さず、テンポは「推定」と書く', () => {
    const s = parseChoreoSheet(JSON.stringify({
      routine: {
        timing: 'on2', bpm: 207, bpmSource: 'swaps', grid: { beatSec: 0.29, provisional: true },
        moves: [{ start: 0, move: 'basic', counts: 8 }, { start: 2.3, move: 'cbl', counts: 16 }],
      },
    }))!;
    expect(s.header).toEqual(['On2', 'テンポ≈207（推定）']);
    expect(s.rows.map(r => r.counts)).toEqual(['', '']);
    expect(s.rows.every(r => r.countUnknown)).toBe(true);
    expect(rowCounts(s.rows[1])).toBe(16);
  });

  it('On2 の見出しは「On2 · BPM · 男＝右スタート」', () => {
    const s = parseChoreoSheet(JSON.stringify({
      leader: { side: 'right' }, style: { onBeat: 'unclear' },
      routine: { timing: 'on2', bpm: 186, bpmSource: 'swaps', moves: [{ start: 0, move: 'basic' }] },
    }))!;
    expect(s.header.join(' · ')).toBe('On2 · BPM 186 · 男＝右スタート');
  });

  it('同じ行で男も回ったら（leaderTurn）短い 1 行を添える。主のターンは女性', () => {
    expect(leaderTurnLabel({ direction: 'left', rotations: 1 })).toBe('男も: レフトターン1回転');
    expect(leaderTurnLabel({ direction: null, rotations: null })).toBe('男も: ターン');
    expect(leaderTurnLabel(null)).toBeNull();
    const both = { by: 'both' as const, direction: 'left' as const, rotations: 3 };
    expect(rowTurnLabel({ move: 'left_turn', turn: both, leaderTurn: { direction: 'left', rotations: 1.5 } }))
      .toBe('女: レフトターン3回転（反時計回り）／男: レフトターン1½回転（反時計回り）');
    expect(rowTurnLabel({ move: 'left_turn', turn: both, leaderTurn: { direction: 'left', rotations: 3 } })).toBe('2人とも: レフトターン3回転（反時計回り）');
    const s = parseChoreoSheet(JSON.stringify({
      routine: { timing: 'on2', moves: [
        { start: 0, move: 'left_turn', turn: { by: 'follower', direction: 'left', rotations: 1.5 }, leaderTurn: { direction: 'right', rotations: 1 } },
        { start: 3, move: 'basic' },
      ] },
    }))!;
    expect(s.rows[0].turn).toBe('女: レフトターン1½回転（反時計回り）');
    expect(s.rows[0].leaderTurn).toBe('男も: ライトターン1回転');
    expect(s.rows[1].leaderTurn).toBeNull();
  });

  it('routine が無ければ null', () => {
    expect(parseChoreoSheet(JSON.stringify({ events: [] }))).toBeNull();
    expect(parseChoreoSheet('not json')).toBeNull();
    expect(parseChoreoSheet(null)).toBeNull();
  });

  it('move_frames/index.json の開始時刻が合わない画像は使わない', () => {
    const s = parseChoreoSheet(JSON.stringify(RESULT))!;
    const m = parseMoveFrames({
      moves: [
        { index: 0, start: 0, url: '/a/01.jpg' },
        { index: 1, start: 9.9, url: '/a/02.jpg' },
        { index: 9, start: 0, url: '/a/10.jpg' },
      ],
    }, s.rows);
    expect([...m.entries()]).toEqual([[0, { strip: '/a/01.jpg', frames: [] }]]);
  });

  it('v2 の index.json は1コマずつの写真を読む（帯も残す）', () => {
    const s = parseChoreoSheet(JSON.stringify(RESULT))!;
    const m = parseMoveFrames({
      version: 2,
      moves: [
        { index: 1, start: 5, url: '/a/02.jpg', frames: [{ t: 5, url: '/a/02_0.jpg' }, { url: '/a/02_1.jpg' }, { t: 6 }] },
        { index: 2, start: 14.2, frames: [] },
      ],
    }, s.rows);
    expect([...m.entries()]).toEqual([
      [1, { strip: '/a/02.jpg', frames: [{ t: 5, url: '/a/02_0.jpg' }, { t: null, url: '/a/02_1.jpg' }] }],
    ]);
  });

  it('作成途中の index.json を見分ける（古い形式は完成扱い）', () => {
    expect(moveFramesPending({ complete: false, moves: [] })).toBe(true);
    expect(moveFramesPending({ complete: true, moves: [] })).toBe(false);
    expect(moveFramesPending({ version: 1, moves: [] })).toBe(false);
  });

  it('カウント（技の頭 = 1）', () => {
    expect(countAt(10, 10, 0.5)).toBe(1);
    expect(countAt(10.49, 10, 0.5)).toBe(1);
    expect(countAt(10.5, 10, 0.5)).toBe(2);
    expect(countAt(13.6, 10, 0.5)).toBe(8);
    expect(countAt(14.0, 10, 0.5)).toBe(1);
  });

  it('新形式レポートの冒頭サマリは、最初の段落の頭から文単位で短い1行だけ', () => {
    expect(reportSummary(REPORT_MD)).toEqual(['右の男性（黒シャツ）がリーダー。On1・BPM 96。']);
    expect(reportSummary('# 旧\n\n長い結論\n## 1. 結論')).toEqual([]);
    // 実際のレポート（2f4b6919）: 長い段落は文の途中で切らず、収まる文までで止める
    const real = [
      '# Fadi Fusion & Linda Aramendiz ソーシャル（Stardance）',
      '',
      'リーダーは開始時点で画面右にいる帽子・白黒柄シャツの男性。スタイルの On1/On2 は不明。音声なし（画面収録）なので、テンポは 1×8 ≈ 2.4秒と推定した。',
      '即興の多いソーシャルで、技は CBL とインサイドターンが中心。そこに男性の自分ターンとクローズドの密着ベーシックが混ざる。カメラが2人の周りを回り込む撮影。',
      '',
      '## 振付シート',
      '## 詳細（根拠）',
    ].join('\n');
    expect(reportSummary(real)).toEqual(['リーダーは開始時点で画面右にいる帽子・白黒柄シャツの男性。スタイルの On1/On2 は不明。']);
    // 最初の文だけで長すぎるなら出さない
    expect(reportSummary(`# t\n\n${'あ'.repeat(80)}。\n## 詳細`)).toEqual([]);
    // 技名の「?」では切らない
    expect(reportSummary('# t\n\n技は CBL＋アウトサイド? が中心。\n## 詳細')).toEqual(['技は CBL＋アウトサイド? が中心。']);
  });
});

describe('ReportModal の振付シート表示', () => {
  beforeEach(() => {
    localStorage.setItem('motionlab.reportView', 'list'); // 既定はめくり。ここは一覧（振付シート）の表示を見る
    vi.mocked(getJobDetail).mockResolvedValue({
      id: JOB_ID, videoId: 'v', status: 'done', preset: 'salsa-pair', retryCount: 0,
      errorMessage: null, createdAt: '', finishedAt: null,
      reportMd: REPORT_MD, resultJson: JSON.stringify(RESULT), specSnapshot: '',
    } as Awaited<ReturnType<typeof getJobDetail>>);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(INDEX_URL);
      expect(init?.cache).toBe('no-store');
      return {
        ok: true,
        json: async () => ({ version: 1, moves: [{ index: 2, start: 14.2, end: 19.4, url: `/analysis-output/${JOB_ID}/out/move_frames/03_014.2.jpg` }] }),
      };
    }));
  });
  // jsdom の <video>/<audio> は play() を持たない（練習プレイヤー・画面スリープ防止が呼ぶ）
  let playSpy: ReturnType<typeof vi.spyOn>;
  let pauseSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    playSpy.mockRestore();
    pauseSpy.mockRestore();
  });

  it('1行 = 1技のカード（技名・カウントごとの動き・普通の言葉・写真）で出し、詳細は折りたたむ', async () => {
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} onClose={() => {}} />);
    const rows = await screen.findAllByTestId('choreo-row');
    expect(rows).toHaveLength(4);
    expect(screen.getByText('On1 · BPM 96 · 男＝右スタート')).toBeInTheDocument();
    expect(screen.getByText('右の男性（黒シャツ）がリーダー。On1・BPM 96。')).toBeInTheDocument();

    const third = within(rows[2]);
    expect(third.getByText('#3')).toBeInTheDocument();
    expect(third.getByText('0:14')).toBeInTheDocument();
    expect(third.getByText('男の左手×女の右手で CBL＋インサイドターン（1回転半）')).toBeInTheDocument();
    // 前の CBL で女性が右へ抜けた → この技は男が左から
    expect(third.getByTestId('start-pos')).toHaveTextContent('立ち位置：男が左');
    expect(within(rows[0]).getByTestId('start-pos')).toHaveTextContent('立ち位置：男が右');
    expect(third.getByLabelText('推定')).toBeInTheDocument();
    // カウントごとの細かい動きは押すまで畳んでおく
    expect(third.getByText('カウントごとの動き').closest('details')).not.toHaveAttribute('open');
    expect(third.getByText('5-6-7')).toBeInTheDocument();
    expect(third.getByText('頭上で回す')).toBeInTheDocument();
    expect(third.getByText('左回り1½')).toBeInTheDocument();
    // 回転・通る側は図の下の説明に、手は見出しと「終わり」に
    expect(third.getByTestId('end-hand')).toBeInTheDocument();
    expect(third.getByText('女が男の左側を通る ／ 女: インサイドターン1½回転（反時計回り）')).toBeInTheDocument();
    expect(third.queryByText('3行目は出さない')).toBeNull();
    await waitFor(() => {
      expect(third.getByRole('img')).toHaveAttribute('src', `${BASE}/analysis-output/${JOB_ID}/out/move_frames/03_014.2.jpg`);
    });
    expect(within(rows[0]).queryByRole('img')).toBeNull();
    expect(within(rows[0]).queryByLabelText('推定')).toBeNull();
    // 元動画が無ければカードは押せない
    expect(rows[0]).not.toHaveAttribute('role', 'button');

    // 詳細（元の Markdown）は押すまで出ない
    expect(screen.queryByText('詳しい根拠の文章')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /詳細を表示/ }));
    expect(screen.getByText('詳しい根拠の文章')).toBeInTheDocument();
  });

  it('v2 の写真は1コマずつ横スクロールの列で出す', async () => {
    const frames = [0, 1, 2, 3, 4].map(k => ({ t: 14.2 + k, url: `/analysis-output/${JOB_ID}/out/move_frames/03_014.2_${k}.jpg` }));
    Object.assign(frames[1], { count: 5, label: '通過' });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ version: 2, complete: true, moves: [{ index: 2, start: 14.2, end: 19.4, url: `/analysis-output/${JOB_ID}/out/move_frames/03_014.2.jpg`, frames }] }),
    })));
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} onClose={() => {}} />);
    const rows = await screen.findAllByTestId('choreo-row');
    const third = within(rows[2]);
    await waitFor(() => expect(third.getAllByRole('img')).toHaveLength(5));
    const imgs = third.getAllByRole('img');
    expect(imgs[0]).toHaveAttribute('src', `${BASE}/analysis-output/${JOB_ID}/out/move_frames/03_014.2_0.jpg`);
    expect(imgs[4]).toHaveAttribute('alt', '#3 CBL＋インサイドターン（1回転半） 5/5コマ目');
    expect(third.getByTestId('choreo-shots')).toBeInTheDocument();
    // 見どころのコマには拍と説明（画像に焼かず文字で）
    expect(imgs[1]).toHaveAttribute('alt', '#3 CBL＋インサイドターン（1回転半） 2/5コマ目 5拍目 通過');
    expect(third.getAllByTestId('shot-caption')).toHaveLength(1);
    expect(third.getByTestId('shot-caption')).toHaveTextContent('5通過');
    // 上から見た図（SVG は読み上げず、下の説明を読む）
    expect(third.getByTestId('move-diagram')).toHaveTextContent('女: インサイドターン1½回転（反時計回り）');
    // 元動画が無い（カードが押せない）ときは、コマを押すと原寸を開く
    expect(imgs[1].closest('a')).toHaveAttribute('href', `${BASE}/analysis-output/${JOB_ID}/out/move_frames/03_014.2_1.jpg`);
  });

  it('写真がまだ無い・作成途中なら、揃うまで読み直す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const responses = [
      { ok: false, json: async () => null },
      { ok: true, json: async () => ({ version: 1, complete: false, moves: [] }) },
      { ok: true, json: async () => ({ version: 1, complete: true, moves: [{ index: 0, start: 0, end: 5, url: '/x/01.jpg' }] }) },
    ];
    const fetchMock = vi.fn(async () => responses.shift() ?? responses[0]);
    // 3D の譜面（dance.json）を探す分は数えない。ここで見るのは写真の目録の読み直しだけ
    vi.stubGlobal('fetch', (url: string) => (url.includes('/dance.json') ? Promise.resolve({ ok: false }) : fetchMock()));
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} onClose={() => {}} />);
    const rows = await screen.findAllByTestId('choreo-row');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(within(rows[0]).queryByRole('img')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
    await waitFor(() => expect(within(rows[0]).getByRole('img')).toHaveAttribute('src', `${BASE}/x/01.jpg`));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // 完成したらもう読まない
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('元動画があればカードを押すとその技の区間をスロー再生する', async () => {
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} videoUrl={`${BASE}/hls/v/playlist.m3u8`} onClose={() => {}} />);
    const rows = await screen.findAllByTestId('choreo-row');
    expect(screen.queryByText(/0\.5×/)).toBeNull();
    fireEvent.click(rows[2]);
    expect(await screen.findByText('#3 CBL＋インサイドターン（1回転半）（1-8）')).toBeInTheDocument();
    expect(screen.getByText('0.5×')).toBeInTheDocument();
    expect(rows[2]).toHaveAttribute('aria-label', '#3 CBL＋インサイドターン（1回転半） を再生');
    // もう一度押すと閉じる
    fireEvent.click(rows[2]);
    await waitFor(() => expect(screen.queryByText('0.5×')).toBeNull());
  });

  it('通し練習: 全部の技をカウント付きで流し、次の技の名前を出す（動画なしでもカウントだけで進む）', async () => {
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} onClose={() => {}} />);
    await screen.findAllByTestId('choreo-row');
    fireEvent.click(screen.getByRole('button', { name: '▶ 通し練習' }));
    expect(await screen.findByText('通し練習（#1〜#4）')).toBeInTheDocument();
    // カウントイン中は最初の技が「次」
    expect(await screen.findByTestId('practice-next')).toHaveTextContent('次: ベーシック');
    // 速さの操作。動画が無いので「動画の音」は出さない
    expect(screen.getByRole('button', { name: '0.75×' })).toBeInTheDocument();
    // カウントの音（クリック・声）は廃止
    expect(screen.queryByRole('button', { name: 'クリック' })).toBeNull();
    expect(screen.queryByRole('button', { name: '声' })).toBeNull();
    expect(screen.queryByRole('button', { name: /動画$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '再生を閉じる' }));
    await waitFor(() => expect(screen.queryByText('通し練習（#1〜#4）')).toBeNull());
  });

  it('範囲ループ: カードの長押しで始め、もう 1 枚押すと #2〜#4 を繰り返す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} videoUrl={`${BASE}/hls/v/playlist.m3u8`} onClose={() => {}} />);
    const rows = await screen.findAllByTestId('choreo-row');
    fireEvent.pointerDown(rows[1], { button: 0, clientX: 10, clientY: 10 });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.pointerUp(rows[1]);
    // 長押しの後の click は再生に渡さない
    fireEvent.click(rows[1]);
    expect(screen.queryByText(/^#2 CBL/)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('#2 から。終わりのカードを押してください');
    fireEvent.click(rows[3]);
    expect(await screen.findByText('範囲ループ #2〜#4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ループ' })).toHaveAttribute('aria-pressed', 'true');
    // ボタンからも選べる（1 枚目 = 始め、2 枚目 = 終わり。逆順でもよい）
    fireEvent.click(screen.getByRole('button', { name: '⟷ 範囲ループ' }));
    expect(screen.getByRole('status')).toHaveTextContent('始めのカードを押してください');
    fireEvent.click(rows[2]);
    fireEvent.click(rows[0]);
    expect(await screen.findByText('範囲ループ #1〜#3')).toBeInTheDocument();
  });

  it('routine が無いジョブは従来の Markdown をそのまま出す', async () => {
    vi.mocked(getJobDetail).mockResolvedValue({
      id: JOB_ID, videoId: 'v', status: 'done', preset: 'salsa-pair', retryCount: 0,
      errorMessage: null, createdAt: '', finishedAt: null,
      reportMd: '# 旧レポート\n\n- 旧本文', resultJson: JSON.stringify({ events: [] }), specSnapshot: '',
    } as Awaited<ReturnType<typeof getJobDetail>>);
    render(<ReportModal jobId={JOB_ID} videoTitle="テスト" baseUrl={BASE} onClose={() => {}} />);
    expect(await screen.findByText('旧本文')).toBeInTheDocument();
    expect(screen.queryByTestId('choreo-row')).toBeNull();
    expect(screen.queryByRole('button', { name: /詳細を表示/ })).toBeNull();
  });
});
