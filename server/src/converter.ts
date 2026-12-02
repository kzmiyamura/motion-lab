import ffmpeg from 'fluent-ffmpeg';
import ffmpegPathImport from 'ffmpeg-static';
import ffprobeStaticImport from 'ffprobe-static';
import { existsSync, mkdirSync } from 'node:fs';

// ffmpeg-static/ffprobe-static は CJS モジュールで default export が string 型。
// NodeNext moduleResolution 下では default import の型解決が正しく効かないためキャストする。
const ffmpegPath = ffmpegPathImport as unknown as string | null;
const ffprobePath = (ffprobeStaticImport as unknown as { path: string }).path;
if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
if (ffprobePath) ffmpeg.setFfprobePath(ffprobePath);

export interface ConvertResult {
  durationSec: number;
  hlsPlaylistPath: string;
  thumbnailPath: string;
}

function probeDuration(inputPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, data) => {
      if (err) return reject(err);
      resolve(data.format.duration ?? 0);
    });
  });
}

/** timemark（"HH:MM:SS.xx"）を秒に直す。読めなければ null */
export function timemarkToSec(tm: string | undefined): number | null {
  const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(tm ?? '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/** 変換済みの秒数と元の長さから進捗（0〜99 の整数）。長さが取れないときは null。完了（100）は呼び出し側が決める */
export function progressPercent(doneSec: number | null, durationSec: number): number | null {
  if (doneSec === null || !(durationSec > 0)) return null;
  return Math.max(0, Math.min(99, Math.floor((doneSec / durationSec) * 100)));
}

function toHls(inputPath: string, outDir: string, durationSec: number, onProgress?: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .on('progress', p => {
        const pct = progressPercent(timemarkToSec(p.timemark), durationSec);
        if (pct !== null) onProgress?.(pct);
      })
      .videoCodec('libx264')
      .audioCodec('aac')
      .outputOptions([
        // キーフレームを fps に依らず 2 秒ごとに固定し、セグメントも 2 秒にする（先頭が小さくなり再生開始が速い）。
        // 以前は -hls_time 6 だけで、元動画のキーフレーム間隔（60fps で約 4.17 秒）に引きずられ先頭が 8.3 秒・4〜5MB になっていた
        '-force_key_frames expr:gte(t,n_forced*2)',
        '-hls_time 2',
        '-hls_playlist_type vod',
        `-hls_segment_filename ${outDir}/segment_%03d.ts`,
      ])
      .output(`${outDir}/playlist.m3u8`)
      .on('end', () => resolve())
      .on('error', reject)
      .run();
  });
}

function extractThumbnail(inputPath: string, durationSec: number, outDir: string, filename: string): Promise<void> {
  const seekSec = Math.min(Math.max(durationSec * 0.1, 1), Math.max(durationSec - 0.5, 1));
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .seekInput(seekSec)
      .frames(1)
      .output(`${outDir}/${filename}`)
      .on('end', () => resolve())
      .on('error', reject)
      .run();
  });
}

/** 元動画を HLS + サムネイルに変換する。出力先ディレクトリは呼び出し元で作成済みの想定。 */
export async function convertVideo(
  inputPath: string,
  hlsOutDir: string,
  thumbnailOutDir: string,
  id: string,
  onProgress?: (percent: number) => void,
): Promise<ConvertResult> {
  if (!existsSync(hlsOutDir)) mkdirSync(hlsOutDir, { recursive: true });
  if (!existsSync(thumbnailOutDir)) mkdirSync(thumbnailOutDir, { recursive: true });

  const durationSec = await probeDuration(inputPath);
  await toHls(inputPath, hlsOutDir, durationSec, onProgress);
  const thumbnailFilename = `${id}.jpg`;
  await extractThumbnail(inputPath, durationSec, thumbnailOutDir, thumbnailFilename);

  return {
    durationSec,
    hlsPlaylistPath: `${hlsOutDir}/playlist.m3u8`,
    thumbnailPath: `${thumbnailOutDir}/${thumbnailFilename}`,
  };
}
