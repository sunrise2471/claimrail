import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { init } from '../src/cli.mjs';
import { status } from '../src/commands/status.mjs';
import { repoWithEvidence } from './helpers.mjs';

test('status：显示台账分叉数、baseline 与轻量卡片数', async () => {
  const dir = await repoWithEvidence();
  try {
    await init({ cwd: dir });
    const r = await status({ cwd: dir });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /1 条分叉/);
    assert.match(r.text, /baseline:/);
    assert.equal(r.data.forks, 1);
    assert.ok(r.data.baseline?.sha, JSON.stringify(r.data.baseline));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('status：台账不存在时给可执行下一步', async () => {
  const dir = await repoWithEvidence();
  try {
    const r = await status({ cwd: dir, ledger: '.claimrail/missing.json' });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /claimrail init/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('status：识别行号已漂移、断言仍在别处的证据（待重锚）', async () => {
  const dir = await repoWithEvidence();
  try {
    // 断言 scrollbar-gutter 真实在第 1 行，把台账 ref 改成第 3 行（该行不存在断言）
    const p = join(dir, '.claimrail', 'decisions.json');
    const value = JSON.parse(await readFile(p, 'utf8'));
    value.forks[0].evidence.ref = 'src/ui.tsx:3';
    await writeFile(p, JSON.stringify(value), 'utf8');

    const r = await status({ cwd: dir });
    assert.equal(r.code, 0, r.text);
    assert.equal(r.data.staleRefs.length, 1, JSON.stringify(r.data.staleRefs));
    assert.match(r.text, /待重锚: 1 条/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
