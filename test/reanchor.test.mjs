// 断言内容重锚：行号是脆的，内容才是身份。
// 真实使用里 86% 的阻断是"断言还在、行号过期"（2026-12-01 Stop 钩子活体案例：
// 往 README 加了几行说明，"20-step budget" 从 106 行挪到 115 行就判红）。
// 这组测试钉住三件事：唯一命中要放行并给出新位置；多处命中仍拦；真消失仍拦。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { verify } from '../src/evidence.mjs';
import { makeCtx } from '../src/commands/evidence-ctx.mjs';

const makeRepo = async (bodyLines) => {
  const dir = await mkdtemp(join(tmpdir(), 'cr-reanchor-'));
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  await writeFile(join(dir, 'doc.md'), bodyLines.join('\n'), 'utf8');
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  return dir;
};

const evidence = (ref) => ({ kind: 'repo', ref, asserts: ['20-step budget'] });

test('重锚：行号过期但断言唯一 → 放行并报出新位置', async () => {
  const dir = await makeRepo(['# 标题', '', '第一段说明。', '', 'bench 用 20-step budget 跑了两遍。']);
  try {
    // 断言真实在第 5 行，台账却指向第 2 行（模拟"上面插了几行文档"）
    const r = await verify(evidence('doc.md:2'), makeCtx({ cwd: dir, allowNet: false }));
    assert.equal(r.ok, true, r.why);
    assert.match(r.why, /已按内容重锚到 doc\.md:5/, r.why);
    assert.deepEqual(r.reanchored, { file: 'doc.md', from: 5, to: 5 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('重锚：断言在文件里命中多处 → 仍拦，不猜"那一处"', async () => {
  const dir = await makeRepo(['20-step budget 第一次出现', '', '中间内容（指针落在这里）', '', '20-step budget 第二次出现']);
  try {
    // 指针落在第 3 行（不含断言），断言在 1 和 5 两处都出现 → 无法确定"那一处"
    const r = await verify(evidence('doc.md:3'), makeCtx({ cwd: dir, allowNet: false }));
    assert.equal(r.ok, false, r.why);
    assert.match(r.why, /不唯一/, r.why);
    // 报错必须带命中行号：只说"多处"没法让人知道该把 ref 修到哪
    assert.match(r.why, /命中 2 处.*1、5 行/, r.why);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('重锚：断言真消失 → 仍拦（牙齿不许丢）', async () => {
  const dir = await makeRepo(['# 标题', '', '这里已经没有任何基准口径了。']);
  try {
    const r = await verify(evidence('doc.md:1'), makeCtx({ cwd: dir, allowNet: false }));
    assert.equal(r.ok, false, r.why);
    assert.match(r.why, /里没有声称的要点/, r.why);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('重锚：命中处是本次刚写的行 → 仍拦（先干后证不许被重锚绕过）', async () => {
  const dir = await makeRepo(['# 标题', '', '旧的说明。']);
  try {
    const ctx = makeCtx({
      cwd: dir,
      allowNet: false,
      // 声称第 5 行有断言，而第 5 行确实是本次新增的——重锚不许把"刚写的"洗成"既有做法"
      changed: { ranges: new Map([['doc.md', [[5, 5]]]]), untracked: [], renamed: [] },
    });
    await writeFile(join(dir, 'doc.md'), ['# 标题', '', '旧的说明。', '', '20-step budget 是这次新写的。'].join('\n'), 'utf8');
    const r = await verify(evidence('doc.md:2'), ctx);
    assert.equal(r.ok, false, r.why);
    assert.match(r.why, /本次改动新增\/修改的行/, r.why);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
