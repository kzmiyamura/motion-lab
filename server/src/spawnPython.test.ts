/** python の共通口: Windows の既定の文字コード（cp932）で「½」を print すると落ち、書き終えたレポートが使われなかった */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnPython } from './spawnPython.js';

test('spawnPython: cp932 に無い文字を print しても落ちず、UTF-8 で読める', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spawnpy-'));
  try {
    const script = path.join(dir, 'p.py');
    writeFileSync(script, 'print("女 左回り 1½・¾")\n', 'utf-8');
    const proc = spawnPython(process.env.PYTHON_BIN ?? (process.platform === 'win32' ? 'python' : 'python3'), [script]);
    let out = '';
    proc.stdout.on('data', d => { out += d.toString(); });
    const code = await new Promise((resolve, reject) => { proc.on('error', reject); proc.on('close', resolve); });
    assert.equal(code, 0);
    assert.equal(out.trim(), '女 左回り 1½・¾');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
