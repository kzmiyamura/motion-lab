/** ジョブの写しに対して Claude の段だけを動かす（DB・元のジョブには触らない）: tsx tools/trial-flow.ts <ジョブの写しのディレクトリ> */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import 'dotenv/config';
import { runClaude } from '../src/claudeRunner.js';

const dir = path.resolve(process.argv[2]);
const t0 = Date.now();
await runClaude(dir, readFileSync(path.join(dir, 'spec.md'), 'utf-8'), AbortSignal.timeout(40 * 60 * 1000), {
  copySalsaKnowledge: true,
  onImageProgress: (n, total) => console.log(`images ${n}/${total}`),
});
console.log(`done ${Math.round((Date.now() - t0) / 1000)}s`);
