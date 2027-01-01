/**
 * Claude ランナー — ジョブ作業ディレクトリで claude CLI をヘッドレス実行する。
 * docs/folder-analysis-detailed-design.md §6 参照
 *
 * - プロンプトは prompts/runner-prompt.md 固定部 + spec.md 本文の連結
 * - 設計書は `-p <promptText>` の引数渡しだが、Windows の argv 長制限（~32KB）と
 *   .cmd シム経由の引用符地獄を避けるため stdin 渡しに変更（`claude -p` は
 *   プロンプト引数が無ければ stdin を読む）。argv にはフラグのみを置く
 * - `--dangerously-skip-permissions` は使わない。`--allowedTools` で完結させる
 * - 成否判定は「exit 0 かつ out/report.md 生成」。文言によるレート制限/認証失効の
 *   識別は割れやすいので、判定に使った出力の末尾を必ずエラーメッセージに含める
 */
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordClaudeUsageFromStdout } from './claudeUsage.js';
import { writeDigest } from './digest.js';
import { keepSheets, mainParts, partDir, partRecord, partSection, writeMerged, type MainPart } from './mainParts.js';
import { inParallel } from './split.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 使用量の記録先（<jobDir>/out）とジョブ ID。anchor / turn_judge は <jobDir>/out/<sub> が cwd */
function usageTargetOfSub(subDir: string): { outDir: string; jobId: string } {
  const outDir = path.dirname(subDir);
  return { outDir, jobId: path.basename(path.dirname(outDir)) };
}

const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';
const PROMPT_PATH = path.resolve(__dirname, '../prompts/runner-prompt.md');
const ANCHOR_PROMPT_PATH = path.resolve(__dirname, '../prompts/anchor-prompt.md');
const MAX_TURNS = process.env.CLAUDE_MAX_TURNS ?? '150';   // 続き写真を通して読むと 80 回ほど使う（116859cb で 78）。30 だと途中で切れる
const PYTHON_BIN = process.env.PYTHON_BIN ?? 'python3';
/**
 * 裁定役が必要なときだけ Read する技辞典・On2 の拍の資料（docs/salsa-knowledge）。
 * claude は cwd = jobDir・Read のみ許可で動くので、ジョブの作業ディレクトリの knowledge/ に写して渡す
 */
const KNOWLEDGE_DIR = path.resolve(__dirname, '../../docs/salsa-knowledge');
const KNOWLEDGE_FILES = ['move-dictionary.md', 'on2-timing-and-terms.md'];

/** 辞典を jobDir/knowledge/ に写す。無くても裁定はできる（プロンプトに要約がある）ので失敗は無視 */
function copyKnowledge(jobDir: string): void {
  try {
    const dst = path.join(jobDir, 'knowledge');
    mkdirSync(dst, { recursive: true });
    for (const f of KNOWLEDGE_FILES) {
      const src = path.join(KNOWLEDGE_DIR, f);
      if (existsSync(src)) copyFileSync(src, path.join(dst, f));
    }
  } catch (e) {
    console.warn(`[claudeRunner] knowledge copy failed: ${(e as Error).message}`);
  }
}

/**
 * claude CLI を「ジョブ専用の軽い文脈」で動かすための共通引数（`claude --help` 2.1.289 で確認済みのフラグのみ）。
 *   --safe-mode                 CLAUDE.md（~/.claude/CLAUDE.md を含む）・skills・plugins・hooks・MCP・カスタムコマンドを無効化。
 *                               認証・モデル・組み込みツール・--allowedTools の許可は通常どおり（ログインはそのまま使える）
 *   --strict-mcp-config         --mcp-config 以外の MCP を読まない（safe-mode と二重で MCP のツール定義を文脈に載せない）
 *   --disable-slash-commands    skills を無効化
 *   --exclude-dynamic-system-prompt-sections  cwd・環境情報・git status をシステムプロンプトから外す
 *   --tools <names>             使える組み込みツールをこの一覧だけにする（他のツールの定義を文脈に載せない）
 * CLAUDE_SLIM=0 で従来どおり（フラグ無し）に戻せる。
 */
export function claudeSlimArgs(tools: string[]): string[] {
  if (process.env.CLAUDE_SLIM === '0') return [];
  return [
    '--safe-mode',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--exclude-dynamic-system-prompt-sections',
    '--tools', tools.join(','),
  ];
}

export type ClaudeKind = 'main' | 'anchor' | 'turnJudge' | 'hands' | 'final';

const MODEL_ENV: Record<ClaudeKind, string> = {
  main: 'CLAUDE_MODEL_MAIN',
  anchor: 'CLAUDE_MODEL_ANCHOR',
  turnJudge: 'CLAUDE_MODEL_TURNJUDGE',
  hands: 'CLAUDE_MODEL_HANDS',
  final: 'CLAUDE_MODEL_FINAL',
};

/** 動画を読む全部の段の既定（2027-01-01 ユーザー指定「Sonnet は使わない。Opus 5.6 の effort max」）。速さや消費を理由に下げない */
export const READ_MODEL = 'claude-opus-5-6';
export const READ_EFFORT = 'max';

/**
 * 段階ごとのモデル。既定は READ_MODEL。CLAUDE_MODEL_MAIN / CLAUDE_MODEL_ANCHOR / CLAUDE_MODEL_TURNJUDGE で上書きできる
 * （値は claude CLI の --model にそのまま渡す）。呼ぶたびに読むので再起動なしの単発実行でも効く
 */
export function modelForStep(kind: ClaudeKind, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[MODEL_ENV[kind]]?.trim();
  if (!v) return READ_MODEL;
  // Windows は shell 経由で起動するので、モデル名に使う文字以外は argv に置かない
  if (!/^[\w.\-[\]]+$/.test(v)) {
    console.warn(`[claudeRunner] ${MODEL_ENV[kind]} を無視しました（使えない文字を含む）: ${JSON.stringify(v)}`);
    return READ_MODEL;
  }
  return v;
}

/**
 * 段階ごとの思考量（claude CLI の --effort: low / medium / high / xhigh / max）。既定は READ_EFFORT。
 * CLAUDE_EFFORT_MAIN / CLAUDE_EFFORT_ANCHOR / CLAUDE_EFFORT_TURNJUDGE で上書きできる（不正な値は既定に戻す）
 */
export function effortForStep(kind: ClaudeKind, env: NodeJS.ProcessEnv = process.env): string {
  const name = MODEL_ENV[kind].replace('MODEL', 'EFFORT');
  const v = env[name]?.trim().toLowerCase();
  if (!v) return READ_EFFORT;
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(v)) {
    console.warn(`[claudeRunner] ${name} を無視しました: ${JSON.stringify(v)}`);
    return READ_EFFORT;
  }
  return v;
}

/**
 * claude に渡す環境変数。pm2 を Claude Code の中から起動・再起動すると、そのセッションの印（CLAUDECODE・CLAUDE_CODE_SESSION_ID など）が
 * サーバーに残る。読み取りはどのセッションの子でもないので外す（ログインの CLAUDE_CODE_OAUTH_TOKEN と、こちらの設定 CLAUDE_MODEL_* などは残す）
 */
export function claudeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const session = /^(CLAUDECODE|CLAUDE_CODE_(?!OAUTH_TOKEN$).*|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION)$/;
  return Object.fromEntries(Object.entries(env).filter(([k]) => !session.test(k)));
}

/** claude に渡す引数（プロンプトは stdin。argv にはフラグだけ） */
export function buildClaudeArgs(kind: ClaudeKind, maxTurns: string, model: string | null = modelForStep(kind), effort: string | null = effortForStep(kind)): string[] {
  const read = kind !== 'main';
  return [
    '-p',
    '--allowedTools', read ? 'Read' : 'Bash(python*) Read Write',
    ...claudeSlimArgs(read ? ['Read'] : ['Bash', 'Read', 'Write']),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--max-turns', maxTurns,
    '--output-format', 'json',
  ];
}

/**
 * claude の作業ディレクトリ置き場。リポジトリの外（OS の一時ディレクトリ）にする。
 * ジョブの作業ディレクトリ（server/storage/analysis-jobs/<id>）はリポジトリ内なので、
 * そこを cwd にすると上の階層の CLAUDE.md（リポジトリ直下・server/CLAUDE.md）が毎回の文脈に載る
 */
const WORK_ROOT = process.env.CLAUDE_WORK_ROOT ?? path.join(os.tmpdir(), 'motion-lab-claude');

export function makeWorkdir(label: string, root: string = WORK_ROOT): string {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(path.join(root, `${label.replace(/[^\w.-]/g, '_')}-`));
}

/** 作業場所を消す（失敗は無視。一時ディレクトリなので残っても害は無い） */
export function removeWorkdir(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ }
}

/** 画像だけの作業フォルダ（anchor / turn_judge）を一時の作業場所へ写す */
export function stageFlatDir(srcDir: string, label: string, root?: string): string {
  const dst = makeWorkdir(label, root);
  for (const f of readdirSync(srcDir)) cpSync(path.join(srcDir, f), path.join(dst, f), { recursive: true });
  return dst;
}

/** 本解析で Claude に見せる out/ の中身。動画・コマ画像・原盤（tracks・細かい骨格）・別の段が読む写真（hands）は見せない */
const OUT_SKIP_DIRS = new Set(['report_frames', 'move_frames', 'anchor', 'turn_judge', 'hands', 'check', 'parts']);

export function stageJobDir(jobDir: string, root?: string): string {
  const dst = makeWorkdir(path.basename(jobDir), root);
  const specSrc = path.join(jobDir, 'spec.md');
  if (existsSync(specSrc)) copyFileSync(specSrc, path.join(dst, 'spec.md'));
  const knowledgeSrc = path.join(jobDir, 'knowledge');
  if (existsSync(knowledgeSrc)) cpSync(knowledgeSrc, path.join(dst, 'knowledge'), { recursive: true });
  const outSrc = path.join(jobDir, 'out');
  if (existsSync(outSrc)) {
    cpSync(outSrc, path.join(dst, 'out'), {
      recursive: true,
      filter: src => {
        if (src === outSrc) return true;
        const rel = path.relative(outSrc, src);
        const top = rel.split(path.sep)[0];
        if (OUT_SKIP_DIRS.has(top)) return false;
        const base = path.basename(src);
        return !(/\.(mp4|npz)$/i.test(base) || /\.tracks\.json$/i.test(base) || /^audio\.wav$/i.test(base) || base === 'dance.json');
      },
    });
  } else {
    mkdirSync(path.join(dst, 'out'), { recursive: true });
  }
  return dst;
}

/** Claude が書いた成果物（report.md / result.json）を本来の out/ へ戻す */
export function collectOutputs(workDir: string, jobDir: string): void {
  const outDst = path.join(jobDir, 'out');
  mkdirSync(outDst, { recursive: true });
  for (const f of ['report.md', 'result.json']) {
    const src = path.join(workDir, 'out', f);
    if (existsSync(src)) copyFileSync(src, path.join(outDst, f));
  }
}

export interface RunnerPromptInfo {
  pythonBin: string;
  /** 作業場所の out/digest.json があるか */
  hasDigest: boolean;
  /** 作業場所のファイル一覧（相対パス）。プロンプトに載せて ls を不要にする */
  files: string[];
  /** ストリップ・detail を全部読ませる追加指示を付けるか（Sonnet 用。画像をほとんど読まずに書く傾向がある） */
  readAllImages?: boolean;
  /** 作業場所の out/keyframes にあるストリップ・detail の枚数（readAllImages の指示に書く） */
  imageCount?: number;
  /** 続き写真の指示（flowSection の結果）。無ければ従来どおり */
  flow?: string;
}

/**
 * 本解析で画像を全部読ませるモデルか。2026-10-08 の 6 本比較で Sonnet は 18〜30 枚中 2〜4 枚しか読まず、
 * 女性のターン（turn 45→39/51）と技の種類（コパ・ラップ・シャドー等）が落ちた。Opus は 16〜25 枚読む
 */
export function needsReadAllImages(model: string | null): boolean {
  return !!model && /sonnet/i.test(model);
}

/** ストリップ（*_strip*.jpg）と上半身の詳細（*_detail*.jpg）のファイル名 */
export function listJudgeImages(keyframesDir: string): string[] {
  if (!existsSync(keyframesDir)) return [];
  return readdirSync(keyframesDir).filter(f => /\.jpe?g$/i.test(f) && /_(strip|detail)/i.test(f));
}

export function readAllImagesSection(imageCount: number): string {
  return [
    '## 画像の読み方（このジョブへの追加指示。上の「必要なものだけ Read する」より優先する）',
    '',
    `- \`out/keyframes/\` のターン・CBL のストリップ（\`*_strip*.jpg\`）と上半身の詳細（\`*_detail*.jpg\`）は**全部 Read する**（${imageCount} 枚）。` +
      'digest の数値だけで技・回った人・向き・回転数・手を決めない',
    '- 1 枚ずつではなく、**全部を 1〜2 回の応答にまとめて並列で Read する**（1 回に 14〜27 枚。応答を分けるたびにそれまでの全文脈を読み直すので、回数を減らす）。全部読み終えてから result.json と report.md を書く',
    '- **画像を読んでいない行に `evidence: "seen"` を付けない**（digest の数値だけで埋めた行は `"inferred"`）',
  ].join('\n');
}

/**
 * claude のセッションログ（jsonl）の中身から、Read した画像の枚数（ファイル名の重複なし）を数える。
 * `--output-format json` のエンベロープには道具の呼び出しが入らないので、ログから数える
 */
export function countImageReads(jsonlText: string): number {
  const seen = new Set<string>();
  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.includes('"tool_use"')) continue;
    let o: { type?: string; message?: { content?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
    for (const c of o.message.content as { type?: string; name?: string; input?: { file_path?: unknown } }[]) {
      if (c?.type !== 'tool_use' || c.name !== 'Read' || typeof c.input?.file_path !== 'string') continue;
      const base = path.basename(c.input.file_path.replace(/\\/g, '/'));
      if (/\.(jpe?g|png)$/i.test(base)) seen.add(base);
    }
  }
  return seen.size;
}

/** エンベロープの session_id から、そのセッションのログを探して読む（見つからなければ null） */
export function readSessionLog(stdout: string, workDir: string, projectsDir = path.join(os.homedir(), '.claude', 'projects')): string | null {
  try {
    const sid = (JSON.parse(stdout) as { session_id?: unknown }).session_id;
    if (typeof sid !== 'string' || !/^[\w-]+$/.test(sid)) return null;
    // Claude Code は作業ディレクトリのパスの英数字以外を `-` にしたディレクトリにログを置く
    for (const dir of [workDir.replace(/[^a-zA-Z0-9]/g, '-'), workDir.replace(/[:\\/]/g, '-')]) {
      const p = path.join(projectsDir, dir, `${sid}.jsonl`);
      if (existsSync(p)) return readFileSync(p, 'utf-8');
    }
  } catch { /* noop */ }
  return null;
}

/** 続き写真に並べた踊りの区間 [から, まで]（out/flow/index.json）。読めなければ空 */
export function flowSegments(workDir: string): [number, number][] {
  try {
    const s = JSON.parse(readFileSync(path.join(workDir, 'out', 'flow', 'index.json'), 'utf-8')).segments;
    return Array.isArray(s) ? s : [];
  } catch {
    return [];
  }
}

/** 続き写真（out/flow/flow_*.jpg）のファイル名。無ければ空 */
export function listFlowSheets(workDir: string): string[] {
  const d = path.join(workDir, 'out', 'flow');
  return existsSync(d) ? readdirSync(d).filter(f => /^flow_\d+\.jpg$/i.test(f)).sort() : [];
}

/** 測った動きの記録（motion_facts.py record。だれが・いつ・どちらへ・何回転、女性がどちら側を通ったか）。無ければ空 */
export function motionRecord(workDir: string): string {
  const f = path.join(workDir, 'out', 'flow', 'motion.md');
  return existsSync(f) ? readFileSync(f, 'utf-8').trim() : '';
}

/** 続き写真があるジョブだけに付ける指示（prompts/flow-reading.md + 測った動きの記録 + result.json への書き方） */
export function flowSection(sheets: string[], guide: string, segments: [number, number][] = [], motion = ''): string {
  return [
    '# 続き写真の読み方（このジョブへの追加指示。上の説明と食い違う所はこちらを優先する）',
    '',
    `写真は \`out/flow/\` の ${sheets.length} 枚（\`${sheets[0]}\` 〜 \`${sheets[sheets.length - 1]}\`）。**最初に全部を 1 回で並列に Read し、通しで流れを読んでから**行を決める。`,
    ...(segments.length ? ['', `踊りは ${segments.map(([a, b]) => `${a.toFixed(1)}〜${b.toFixed(1)} 秒`).join(' と ')}。写真はこの間だけを並べてある。この外（一時停止・操作画面・頭に戻った繰り返し）は行にしない。`] : []),
    '',
    guide.trim(),
    '',
    '## 材料の使い分け',
    '',
    '- **誰が何をしたか・並び方・入り方・手のつながり・どこで技が変わるか**は続き写真で決める。計測の技の候補（events）に引きずられない。候補が無い所にも技はある',
    ...(motion ? [
      '- **だれが・いつ・どちらへ・何回転したか、女性が男性のどちら側を通ったか**は、下の「測った動きの記録」に合わせる。全コマの骨格を通して測ったもので、写真を目で追うより確か' +
        '（答えの分かっているターン 38 回で、向きは全部合っていた。回転数は ±½ の誤差がある）。digest の `events`・`spin` より優先する',
      '- **`out/keyframes/` の写真は開かない**（記録の方が確か）。見るのは続き写真だけ。記録と続き写真が食い違って見えたら、記録を採って自信を下げる',
      '- 記録にある動きは、どの行かに必ず書く。書いていない動きが残ったら読み落とし。通り抜けるときの向き直り（½〜¾）はターンと書かない',
    ] : [
      '- **回る向きと回転数**は続き写真だけで決めない（半拍おきなので読み違えた例がある）。ターンごとに `out/keyframes/` のストリップ（0.1 秒刻み）を読み、計測の `spin` と照らす。ストリップと `spin` が同じなら、続き写真の印象よりそちらを採る',
      '- 計測が女性のターンとした所は、ストリップで顔→背中→顔と 1 周していないと確かめられたときだけ外す。写真が小さくて分からないだけなら、ターンとして残して自信を下げる',
    ]),
    '- 写真のカウントは計算で出したもの。自分で数え直して変えない。カウントの無い写真なら、本文にもカウントの数字を書かない',
    '- 動画が頭に戻って同じ映像が繰り返す所、題字、録画の操作画面は行にしない',
    '',
    ...(motion ? ['## 測った動きの記録（向きは本人から見た左・右）', '', motion, ''] : []),
    '## result.json への書き方',
    '',
    '- カウントのある写真では、行は 8 カウントごとに 1 つ。`start` は**その 8 カウントの「1」の秒**（写真の下の段の左端）。同じ技が続いても 8 カウントごとに行を分ける',
    '- **1 行に書くのは、上の段の 5-6-7-8 と、そのすぐ下の段の 1-2-3-4 の 2 段だけ**（`start` の約 4 拍前から 4 拍後まで）。`turn`・`leaderTurn`・`holdStart`・`holdEnd`・`story` も全部この範囲。下の段のあとに来る 5-6-7 の動き（男性のターンなど）は**次の行**に書く。この行に混ぜない。時系列は「5-6-7 の準備や男性のターン → 1-2-3 の本体」の順になる',
    '- 各行に `story` を必ず付ける: `{"entry": "入り方", "leader": "男性がすること", "follower": "女性がすること"}`。どれも 1 文・全角 45 文字まで。見えない欄は null。`steps` は書かない',
    '- **女性を通す行（CBL・逆CBL・シャドーへ引き込む等）には必ず `"entryMove"` を書く**。通り始める直前の約 0.5 秒のコマを見て、次の 1 つを選ぶ: `"open_break"`（手をつないだまま 2 人とも後ろ足に体重を乗せて離れる。つないだ手の片方が上がっていてもよい）/ `"closed"`（組んだまま）/ `"turn"`（ターンから止まらずに続く）/ `"other"`。動画の最初の行も、映っている範囲の直前のコマで選ぶ。`open_break` は画面の技名が「オープンブレイクからの…」になるので、`name` には入れない',
    '- 組んだまま揺れているだけの行は `move: "other"`・`name: "組んだまま揺れる"`・`holdStart: "closed"`',
    '- 名前に「?」を付けない。自信の低さは `confidence` に書く（0.5 未満なら画面で「たぶん」と出る）',
  ].join('\n');
}

/** 作業場所の主なファイル（相対パス）。keyframes はファイル名が多いので digest 側に任せ、個数だけ書く */
export function listWorkdirFiles(workDir: string): string[] {
  const out: string[] = [];
  const add = (rel: string) => { if (existsSync(path.join(workDir, rel))) out.push(rel); };
  add('spec.md');
  for (const f of ['digest.json', 'measurements.json', 'report.md', 'result.json']) add(`out/${f}`);
  const kfDir = path.join(workDir, 'out', 'keyframes');
  if (existsSync(kfDir)) out.push(`out/keyframes/ （JPEG ${readdirSync(kfDir).filter(f => /\.jpe?g$/i.test(f)).length} 枚。一覧は digest.json の events[].strips / contested[].frames / keyframes）`);
  const knDir = path.join(workDir, 'knowledge');
  if (existsSync(knDir)) for (const f of readdirSync(knDir)) out.push(`knowledge/${f}`);
  return out;
}

/** 固定プロンプト + サーバーが埋めた実行環境 + spec.md 本文 */
export function buildRunnerPrompt(basePrompt: string, specMarkdown: string, info: RunnerPromptInfo): string {
  const env = [
    '## 実行環境（サーバーが用意した情報。**下調べ不要。`ls` や環境の探索（Python の場所探し・`.env` の確認など）をしない**）',
    '',
    `- Python の実パス: \`${info.pythonBin}\`（Bash で python を使うときはこのパスをそのまま使う。探さない。\`-I\` を付けるなら \`-X utf8\` も付ける: \`-I\` は環境変数を無視するので、付けないと日本語の print で UnicodeEncodeError になり、実行し直しになる）`,
    ...(info.hasDigest
      ? ['- **最初に `out/digest.json` を Read する。** 計測の要約（判定・信頼度・拍・技の候補・手のつなぎ・contested・キーフレーム一覧）をサーバーが先に作ってある。' +
         '`out/measurements.json` 全体（全フレームの骨格 `persons[]`）は読まなくてよい。要約に無い値が要るときだけ必要な範囲を読む',
         '- 計算（集計・整形）は要約に済んでいる。自作の要約スクリプトを書かない']
      : []),
    '- 作業ディレクトリのファイル（これで全部）:',
    ...info.files.map(f => `  - \`${f}\``),
    '- 成果物は `out/result.json` と `out/report.md`（Write で直接書く。result.json の組み立てに Python スクリプトが要るときだけ上の python を使う）。書き終えたら、読み返し・誤記探しの追加確認はせず、短い要約だけ返して終える',
  ].join('\n');
  const extra = info.readAllImages && (info.imageCount ?? 0) > 0 ? `\n\n${readAllImagesSection(info.imageCount!)}` : '';
  return `${basePrompt}\n\n${env}${extra}${info.flow ? `\n\n${info.flow}` : ''}\n\n---\n\n${specMarkdown}`;
}

/** レート制限・使用量上限。リトライ（バックオフ）対象 */
export class ClaudeRateLimitError extends Error {}
/** ログイン失効。人間の介入が必要なので即 error */
export class ClaudeAuthError extends Error {}

export interface ClaudeRunResult {
  reportMd: string;
  /** out/result.json の生文字列（生成されなかった場合 null） */
  resultJson: string | null;
  /** 長い動画を分けて読んだときの数。report.md は最初の受け持ちの分しか無いので、行から作り直すこと */
  parts?: number;
}

function tailOf(stdout: string, stderr: string): string {
  return `stdout: ${stdout.slice(-1000)}\nstderr: ${stderr.slice(-1000)}`;
}

/**
 * リーダーアンカー: 解析前に Claude に静止画数枚を見せて
 * 「リーダーが画面左右どちらか」を1回だけ判定させる（CLAUDE.md その9 / ユーザー方針:
 * 写真を見れば間違えようがない意味判断は Claude、フレーム比例の計測はルールの分業）。
 *
 * 戻り値は analyze_pair.py の --leader-hint 形式（例: "right@5.00"）。
 * 判定不能・claude 不在・パース失敗は null（CV側の中央値多数決にフォールバック）
 */
export async function runClaudeAnchor(anchorDir: string, signal: AbortSignal): Promise<string | null> {
  return (await runClaudeAnchorReport(anchorDir, signal)).hint;
}

export interface AnchorReport {
  hint: string | null;
  attempts: number;
  /** 取れなかった理由（最後の試行。成功時は null） */
  reason: string | null;
}

/** アンカーを最大 2 回試す（1 回目が max-turns 超過・JSON なし等で空振りしても、もう一度だけ聞く）。理由を残す */
export async function runClaudeAnchorReport(anchorDir: string, signal: AbortSignal, maxAttempts = 2): Promise<AnchorReport> {
  let reason: string | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const r = await runClaudeAnchorOnce(anchorDir, signal);
    if (r.hint) return { hint: r.hint, attempts: attempt, reason: null };
    reason = r.reason;
    console.warn(`[claudeAnchor] attempt ${attempt}/${maxAttempts} failed: ${reason}`);
  }
  return { hint: null, attempts: maxAttempts, reason };
}

function runClaudeAnchorOnce(anchorDir: string, signal: AbortSignal): Promise<{ hint: string | null; reason: string | null }> {
  return new Promise(resolveRaw => {
    const resolve = (hint: string | null, reason: string | null = null) => resolveRaw({ hint, reason });
    let workDir: string;
    try { workDir = stageFlatDir(anchorDir, 'anchor'); } catch { return resolve(null, 'stage-failed'); }
    // ファイル名は 000002.0_anchor.jpg のようにゼロ埋め。モデルには ls が無く推測で外す（全件空振りの原因だった）ので、一覧を渡す
    const names = readdirSync(workDir).filter(f => /\.jpe?g$/i.test(f)).sort();
    const promptText = `${readFileSync(ANCHOR_PROMPT_PATH, 'utf-8')}\n\n画像ファイル（これで全部。この名前のまま Read する。\`t\` はファイル名の先頭の秒数）:\n${names.map(n => `- ${n}`).join('\n')}\n`;
    const model = modelForStep('anchor');
    const proc = spawn(CLAUDE_BIN, buildClaudeArgs('anchor', '10', model), {
      cwd: workDir,
      env: claudeEnv(),
      signal,
      shell: process.platform === 'win32',
    });
    let stdout = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stdin.on('error', () => { /* noop */ });
    proc.stdin.write(promptText);
    proc.stdin.end();
    proc.on('error', e => { removeWorkdir(workDir); resolve(null, `spawn-error: ${e.message}`); });
    proc.on('exit', code => {
      removeWorkdir(workDir);
      const u = usageTargetOfSub(anchorDir);
      recordClaudeUsageFromStdout(u.outDir, u.jobId, 'anchor', stdout, model);
      if (code !== 0) return resolve(null, `exit-code ${code}`);
      try {
        // --output-format json のエンベロープから結果テキストを取り出し、その中の JSON を拾う
        const envelope = JSON.parse(stdout) as { result?: string; subtype?: string };
        const text = envelope.result ?? '';
        const m = text.match(/\{[^{}]*"leaderSide"[^{}]*\}/);
        if (!m) return resolve(null, `no-json (subtype=${envelope.subtype ?? '?'}, result=${text.slice(0, 120).replace(/\s+/g, ' ')})`);
        const parsed = JSON.parse(m[0]) as { t: number | null; leaderSide: 'left' | 'right' | null; leaderLook?: string };
        if (parsed.leaderSide !== 'left' && parsed.leaderSide !== 'right') return resolve(null, `undecided (leaderSide=${parsed.leaderSide})`);
        if (typeof parsed.t !== 'number') return resolve(null, 'no-time');
        console.log(`[claudeAnchor] leader=${parsed.leaderSide} at t=${parsed.t} (${parsed.leaderLook ?? '?'})`);
        resolve(`${parsed.leaderSide}@${parsed.t.toFixed(2)}`);
      } catch (e) {
        resolve(null, `parse-error: ${e instanceof Error ? e.message : e}`);
      }
    });
  });
}

const TURN_JUDGE_PROMPT_PATH = path.resolve(__dirname, '../prompts/turn-judge-prompt.md');

/** turn_judge.py strips が書く events.json の 1 件 */
export interface TurnJudgeItem {
  id: string; file: string; t: number; kind: 'turn' | 'cbl'; cvTurner: 'leader' | 'follower';
  from: number; to: number; frames: number; cvRotations?: number | null;
}

export interface TurnJudgeRun {
  /** Claude の答え（{events: [...]}）。読めなければ null */
  judge: { events: unknown[] } | null;
  elapsedMs: number;
  raw: string;
}

/**
 * ターンの判定: 場面ごとの一覧画像（turn_judge.py strips）を 1 回の呼び出しでまとめて見せ、
 * 回った人・向き・回転数・自信を JSON で答えさせる（CLAUDE.md その9: 写真で分かる判断は Claude に聞く）。
 * 呼び出しは動画 1 本につき 1 回。画像は Read で 1 枚ずつ読むので max-turns は場面数 + 余裕。
 * レート制限は ClaudeRateLimitError、ログイン失効は ClaudeAuthError、それ以外の失敗は judge: null
 */
export function runClaudeTurnJudge(stripDir: string, items: TurnJudgeItem[], signal: AbortSignal): Promise<TurnJudgeRun> {
  const listing = items.map(it =>
    `- ${it.id}: \`${it.file}\` — ${it.kind === 'cbl' ? 'CBL（入れ替わり）で手が上がっていた' : 'ターン'}。` +
    `CV の見立て: ${it.cvTurner === 'leader' ? 'リーダー（青枠）' : 'フォロワー（ピンク枠）'}が回る。` +
    `${it.from.toFixed(2)}〜${it.to.toFixed(2)} 秒（${it.frames} コマ）`,
  ).join('\n');
  const promptText = `${readFileSync(TURN_JUDGE_PROMPT_PATH, 'utf-8')}\n\n## 場面の一覧（${items.length} 件）\n\n${listing}\n`;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let workDir: string;
    try { workDir = stageFlatDir(stripDir, 'turnjudge'); } catch (e) { return reject(e as Error); }
    const model = modelForStep('turnJudge');
    const proc = spawn(CLAUDE_BIN, buildClaudeArgs('turnJudge', String(items.length + 10), model), {
      cwd: workDir,
      env: claudeEnv(),
      signal,
      shell: process.platform === 'win32',
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.stdin.on('error', () => { /* noop */ });
    proc.stdin.write(promptText);
    proc.stdin.end();
    proc.on('error', err => { removeWorkdir(workDir); reject(new ClaudeAuthError(`claude CLI を起動できません: ${err.message}`)); });
    proc.on('exit', code => {
      removeWorkdir(workDir);
      const elapsedMs = Date.now() - started;
      const u = usageTargetOfSub(stripDir);
      recordClaudeUsageFromStdout(u.outDir, u.jobId, 'turnJudge', stdout, model);
      const combined = `${stdout}\n${stderr}`;
      let resultText = '';
      try {
        resultText = (JSON.parse(stdout) as { result?: string }).result ?? '';
      } catch { /* エンベロープが壊れている */ }
      if (/rate limit|usage limit|overloaded/i.test(code === 0 ? resultText : combined) && !/"events"\s*:/.test(resultText)) {
        reject(new ClaudeRateLimitError(`レート制限を検知しました。\n${tailOf(stdout, stderr)}`));
        return;
      }
      if (code !== 0 && /not logged in|please log ?in|authentication|invalid api key/i.test(combined)) {
        reject(new ClaudeAuthError(`Claude CLI の再ログインが必要です。\n${tailOf(stdout, stderr)}`));
        return;
      }
      resolve({ judge: code === 0 ? parseJudge(resultText) : null, elapsedMs, raw: resultText || tailOf(stdout, stderr) });
    });
  });
}

/** 答えの文字列から {"events": [...]} を拾う（前後に説明文・コードブロックが付いていても読む） */
export function parseJudge(text: string): { events: unknown[] } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { events?: unknown };
    return Array.isArray(parsed.events) ? { events: parsed.events } : null;
  } catch {
    return null;
  }
}

export interface RunClaudeOptions {
  /** prompts/ 内のファイル名。省略時は runner-prompt.md（salsa-pair） */
  promptFile?: string;
  /** サルサ用の技辞典を knowledge/ に写すか（省略時 true = 従来どおり） */
  copySalsaKnowledge?: boolean;
  /** out/digest.json を作って渡すか（省略時 true。measurements.json の形が salsa-pair 専用なので general は false） */
  digest?: boolean;
  /** 実行中に画像を読んだ枚数（読んだ / 全部）を数秒おきに知らせる。表示用。失敗しても解析には影響しない */
  onImageProgress?: (read: number, total: number) => void;
}

/** 実行中のセッションログ（作業場所ごとに 1 本）を探して、読んだ画像の枚数を数える。見つからなければ null */
export function countImageReadsLive(workDir: string, projectsDir = path.join(os.homedir(), '.claude', 'projects')): number | null {
  try {
    for (const dir of [workDir.replace(/[^a-zA-Z0-9]/g, '-'), workDir.replace(/[:\\/]/g, '-')]) {
      const d = path.join(projectsDir, dir);
      if (!existsSync(d)) continue;
      const f = readdirSync(d).find(n => n.endsWith('.jsonl'));
      if (f) return countImageReads(readFileSync(path.join(d, f), 'utf-8'));
    }
  } catch { /* noop */ }
  return null;
}

/**
 * 本解析の claude に渡す環境変数。PYTHONUTF8=1 で、Claude が Bash の python で書くファイル（result.json 等）を UTF-8 にする。
 * Windows の Python は既定で cp932 で書くので、encoding を付け忘れると normalize_routine.py が読めず、
 * サーバー側（utf-8 で読む）でも日本語が化ける（2026-10-08 Sonnet の試走で発生）
 */
export function mainEnv(base: NodeJS.ProcessEnv = claudeEnv()): NodeJS.ProcessEnv {
  return { ...base, PYTHONUTF8: '1' };
}

/**
 * 本解析で Read した画像の枚数を pm2 ログに 1 行出す。全部読ませる指示を付けたのに半分も読んでいなければ警告にする。
 * 失敗しても何もしない（ログのためにジョブを落とさない）
 */
function logImageReads(jobId: string, stdout: string, workDir: string, imageCount: number, readAll: boolean): void {
  try {
    const log = readSessionLog(stdout, workDir);
    if (log == null || imageCount === 0) return;
    const n = countImageReads(log);
    const line = `[claudeRunner] job=${jobId.slice(0, 8)} images read ${n}/${imageCount}`;
    if (readAll && n < imageCount * 0.5) console.warn(`${line} — 全部読む指示に対して少ない`);
    else console.log(line);
  } catch { /* noop */ }
}

/** 本文の読み取り。長い動画は続き写真のまとまりごとに分け、2 本ずつ同時に読ませてつなぐ（失敗した分は 1 回だけ読み直す） */
export async function runClaude(jobDir: string, specMarkdown: string, signal: AbortSignal, opts: RunClaudeOptions = {}): Promise<ClaudeRunResult> {
  const parts = mainParts(path.join(jobDir, 'out', 'flow', 'index.json'));
  if (!parts.length) return runMain(jobDir, specMarkdown, signal, opts);
  const seen = parts.map(() => [0, 0]);
  const one = (p: MainPart) => () => runMain(jobDir, specMarkdown, signal, { ...opts, onImageProgress: (read, total) => {
    seen[p.k - 1] = [read, total];
    opts.onImageProgress?.(seen.reduce((s, x) => s + x[0], 0), seen.reduce((s, x) => s + x[1], 0));
  } }, p);
  const got = await inParallel(parts.map(one), 2);
  for (const [i, g] of got.entries()) {
    if (!(g instanceof Error)) continue;
    if (signal.aborted || g instanceof ClaudeRateLimitError || g instanceof ClaudeAuthError) throw g;
    console.warn(`[claudeRunner] job=${path.basename(jobDir).slice(0, 8)} part ${i + 1}/${parts.length} を読み直す: ${g.message.slice(0, 200)}`);
    await one(parts[i])();
  }
  return { ...writeMerged(jobDir, parts), parts: parts.length };
}

function runMain(jobDir: string, specMarkdown: string, signal: AbortSignal, opts: RunClaudeOptions, part?: MainPart): Promise<ClaudeRunResult> {
  const promptPath = opts.promptFile ? path.resolve(__dirname, '../prompts', path.basename(opts.promptFile)) : PROMPT_PATH;
  if (opts.copySalsaKnowledge ?? true) copyKnowledge(jobDir);

  // リポジトリ外の作業場所へ必要なファイルだけ写して、そこを cwd にする（CLAUDE.md を拾わせない）。
  // 成果物（report.md / result.json）は終了後に jobDir/out へ戻す
  const workDir = stageJobDir(jobDir);
  if (opts.digest !== false) writeDigest(path.join(jobDir, 'out'), { pythonBin: PYTHON_BIN }, path.join(workDir, 'out'));
  const model = modelForStep('main');
  const readAll = needsReadAllImages(model);
  const imageCount = listJudgeImages(path.join(workDir, 'out', 'keyframes')).length;
  if (part) keepSheets(workDir, part, listFlowSheets(workDir));
  const flowSheets = listFlowSheets(workDir), guide = readFileSync(path.resolve(__dirname, '../prompts/flow-reading.md'), 'utf-8');
  const motion = part ? partRecord(motionRecord(workDir), part) : motionRecord(workDir);
  const promptText = buildRunnerPrompt(readFileSync(promptPath, 'utf-8'), specMarkdown, {
    pythonBin: PYTHON_BIN,
    hasDigest: existsSync(path.join(workDir, 'out', 'digest.json')),
    files: listWorkdirFiles(workDir),
    readAllImages: readAll,
    imageCount,
    flow: flowSheets.length ? [flowSection(flowSheets, guide, part ? [] : flowSegments(workDir), motion), ...(part ? [partSection(part)] : [])].join('\n\n') : undefined,
  });

  return new Promise((resolve, reject) => {
    const proc = spawn(CLAUDE_BIN, buildClaudeArgs('main', MAX_TURNS, model), {
      cwd: workDir,
      env: mainEnv(),
      signal,
      // Windows で claude が .cmd シムの場合 shell 経由でないと起動できない。
      // argv にはユーザー由来の文字列を置かないためエスケープ問題は起きない
      shell: process.platform === 'win32',
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.stdin.on('error', () => { /* 起動失敗時の EPIPE は exit/error 側で処理 */ });
    proc.stdin.write(promptText);
    proc.stdin.end();

    // 表示用の進捗: 5 秒おきにセッションログから読んだ画像の枚数を数える（Claude は追加で呼ばない。ファイルを読むだけ）
    let imgTimer: NodeJS.Timeout | undefined;
    if (opts.onImageProgress && imageCount > 0) {
      imgTimer = setInterval(() => {
        const n = countImageReadsLive(workDir);
        if (n !== null) opts.onImageProgress!(n, imageCount);
      }, 5000);
      imgTimer.unref();
    }

    proc.on('error', err => {
      clearInterval(imgTimer);
      removeWorkdir(workDir);
      reject(new ClaudeAuthError(
        `claude CLI を起動できません（未インストールの可能性）: ${err.message}。` +
        `server/CLAUDE.md の手順で claude CLI を導入し、CLAUDE_BIN にパスを設定してください`,
      ));
    });

    proc.on('exit', code => {
      clearInterval(imgTimer);
      const home = part ? partDir(jobDir, part) : jobDir;
      collectOutputs(workDir, home);
      removeWorkdir(workDir);
      // リトライでも 1 回ずつ記録する（失敗終了でもエンベロープが読めれば残す）
      recordClaudeUsageFromStdout(path.join(jobDir, 'out'), path.basename(jobDir), 'main', stdout, model);
      logImageReads(path.basename(jobDir), stdout, workDir, imageCount, readAll);
      const combined = `${stdout}\n${stderr}`;
      const tail = tailOf(stdout, stderr);

      if (/rate limit|usage limit|overloaded/i.test(combined)) {
        reject(new ClaudeRateLimitError(`レート制限を検知しました。\n${tail}`));
        return;
      }
      if (/not logged in|please log ?in|authentication|invalid api key/i.test(combined)) {
        reject(new ClaudeAuthError(
          `Claude CLI の再ログインが必要です。ThinkCentre で \`claude\` を対話起動してログインし直してください。\n${tail}`,
        ));
        return;
      }
      if (code !== 0) {
        reject(new Error(`claude exited with code ${code}。\n${tail}`));
        return;
      }
      const reportPath = path.join(home, 'out', 'report.md');
      if (!existsSync(reportPath)) {
        reject(new Error(`claude は正常終了しましたが out/report.md が生成されていません。\n${tail}`));
        return;
      }
      const resultPath = path.join(home, 'out', 'result.json');
      if (part && !existsSync(resultPath)) {
        reject(new Error(`out/result.json が生成されていません（${part.k}/${part.n}）。\n${tail}`));
        return;
      }
      resolve({
        reportMd: readFileSync(reportPath, 'utf-8'),
        resultJson: existsSync(resultPath) ? readFileSync(resultPath, 'utf-8') : null,
      });
    });
  });
}
