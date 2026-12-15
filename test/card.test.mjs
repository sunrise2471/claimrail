import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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
    assert.match(r.text, /防塌缩检查未启用/);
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

test('card：空卡片展示无分叉申报原因，不把"没分叉"静默过', async () => {
  const dir = await repoWithEvidence();
  try {
    const file = await writeCard(dir, {
      schema: 1,
      task_class: 'refactor',
      no_fork_reason: '纯重命名，无分叉',
      forks: [],
    });
    const r = await card({ cwd: dir, ledger: file });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /无分叉申报：纯重命名，无分叉/);
    assert.equal(r.data.no_fork_reason, '纯重命名，无分叉');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('card：无证据且候选代价可算，选了更贵的候选 → 拦（轻量卡不走防塌缩旁路）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fk-card-cost-'));
  try {
    const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    g(['init', '-q']);
    g(['config', 'user.email', 't@t']);
    g(['config', 'user.name', 't']);
    await mkdir(join(dir, 'src'), { recursive: true });
    await mkdir(join(dir, 'refs'), { recursive: true });
    await writeFile(join(dir, 'src', 'cheap.tsx'), 'export const cheapFn = 1;', 'utf8');
    await writeFile(join(dir, 'src', 'expensive.tsx'), 'export const expensiveFn = 1;', 'utf8');
    // fan-in 到 10 以上算贵：在别的文件里造 12 处引用
    for (let i = 0; i < 12; i += 1) {
      await writeFile(join(dir, 'refs', `r${i}.ts`), 'expensiveFn;\n', 'utf8');
    }
    g(['add', '-A']);
    g(['commit', '-qm', 'init']);

    const file = await writeCard(dir, {
      schema: 1,
      task_class: 'api-design',
      forks: [
        {
          fork: '实现选型',
          options: [
            { label: '便宜实现', target: { file: 'src/cheap.tsx', symbol: 'cheapFn' } },
            { label: '贵实现', target: { file: 'src/expensive.tsx', symbol: 'expensiveFn' } },
          ],
          picked: '贵实现',
          evidence: null,
          target: { file: 'src/cheap.tsx', symbol: 'cheapFn' },
          cost_if_wrong: 'low',
          verified: false,
        },
      ],
    });
    const r = await card({ cwd: dir, ledger: file });
    assert.equal(r.code, 1, r.text);
    assert.equal(r.data.violations.length, 1, JSON.stringify(r.data));
    assert.match(r.text, /被规则拦住 1 条/);
    assert.match(r.text, /程序算出更便宜的候选是 low/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
