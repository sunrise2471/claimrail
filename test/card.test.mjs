import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { card } from '../src/commands/card.mjs';
import { repoWithEvidence } from './helpers.mjs';

const writeCard = async (dir, value, name = 'c1.json') => {
  await mkdir(join(dir, '.claimrail', 'cards'), { recursive: true });
  const file = join(dir, '.claimrail', 'cards', name);
  await writeFile(file, JSON.stringify(value), 'utf8');
  return file;
};

const goodCard = {
  schema: 1,
  task_class: 'ui-new',
  forks: [
    {
      fork: '滚动条方案',
      options: ['覆盖式', '留 gutter'],
      picked: '留 gutter',
      evidence: { kind: 'repo', ref: 'src/ui.tsx:1', asserts: ['scrollbar-gutter'] },
      target: { file: 'src/ui.tsx', symbol: 'scrollbar-gutter' },
      cost_if_wrong: 'low',
      verified: true,
    },
  ],
};

test('card：单页卡有本地证据 → 可以继续，输出一页', async () => {
  const dir = await repoWithEvidence();
  try {
    const file = await writeCard(dir, goodCard);
    const r = await card({ cwd: dir, ledger: file });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /【关键决策卡】ui-new · 1 个关键分叉/);
    assert.match(r.text, /✓ 可以继续/);
    assert.equal(r.data.total, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('card：高代价无证据 → 单页卡标出需你定，退出码 1', async () => {
  const dir = await repoWithEvidence();
  try {
    const file = await writeCard(dir, {
      ...goodCard,
      forks: [
        {
          fork: '全屏时桌宠透明化还是隐藏',
          options: ['透明化', '真 hide()'],
          picked: '真 hide()',
          target: { file: 'src/ui.tsx' },
          evidence: null,
          cost_if_wrong: 'high',
          verified: false,
        },
      ],
    });
    const r = await card({ cwd: dir, ledger: file });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /需你定 1 条/);
    assert.match(r.text, /✗ 有待你定的关键决策/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('card：超过 20 条拒绝，避免把设计批次台账伪装成单页卡', async () => {
  const dir = await repoWithEvidence();
  try {
    const forks = Array.from({ length: 21 }, (_, i) => ({
      ...goodCard.forks[0],
      fork: `分叉 ${i + 1}`,
    }));
    const file = await writeCard(dir, { ...goodCard, forks });
    const r = await card({ cwd: dir, ledger: file });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /单页卡最多 20 个分叉/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
