import { Router } from 'express';
import { getJob, jobsAheadOf, type AnalysisJobRow } from '../db.js';
import { getJobProgress } from '../jobProgress.js';
import { jobDirOf } from '../jobWorker.js';
import { readClaudeUsageTotal } from '../claudeUsage.js';

export function toPublicJob(row: AnalysisJobRow) {
  return {
    id: row.id,
    videoId: row.video_id,
    status: row.status,
    preset: row.preset,
    retryCount: row.retry_count,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    // 実行中だけ 0〜99（メモリの値。段階の重みは jobProgress.ts）。取れなければ null
    progress: row.status === 'running' ? getJobProgress(row.id) : null,
    // 待ちのときだけ「あとN件」（実行中 + 先に積まれた待ち）
    queueAhead: row.status === 'queued' ? jobsAheadOf(row) : null,
  };
}

export const jobsRouter = Router();

jobsRouter.get('/:id', (req, res) => {
  const row = getJob(req.params.id);
  if (!row) return res.status(404).json({ error: 'not found' });
  res.json({
    ...toPublicJob(row),
    reportMd: row.report_md,
    resultJson: row.result_json,
    specSnapshot: row.spec_snapshot,
    claudeUsage: readClaudeUsageTotal(jobDirOf(row.id)),
  });
});
