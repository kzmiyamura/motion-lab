/** 手元の写真から手のつなぎを読む（DB・元のジョブには触らない）: tsx tools/read-hands.ts <make_hand_sheets.py の出力> */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import 'dotenv/config';
import { readHands } from '../src/handReader.js';

const dir = path.resolve(process.argv[2]);
const t0 = Date.now();
const r = await readHands(dir, AbortSignal.timeout(40 * 60 * 1000));
writeFileSync(path.join(dir, 'hands.raw.txt'), r.raw, 'utf-8');
writeFileSync(path.join(dir, 'hands.json'), JSON.stringify({ hands: r.hands }, null, 0), 'utf-8');
console.log(`done ${Math.round((Date.now() - t0) / 1000)}s ${r.hands.length} コマ`);
