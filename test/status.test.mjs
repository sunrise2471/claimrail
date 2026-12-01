import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';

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
