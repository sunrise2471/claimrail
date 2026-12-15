import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { init } from '../src/cli.mjs';
import { lightHook } from '../src/commands/hook-light.mjs';
import { ledgerHash, writeSnapshot } from '../src/delivery.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// 轻量钩子的判定只有四个输入：初始化过、动的是设计面、这次工作没申报、同一份工作没拦过。
// 每个用例只改其中一个输入，其余保持"放行"——这样任何一条守卫失效都会当场变红。
async function initializedRepo() {
  const dir = await mkdtemp(join(tmpdir(), 'fk-light-'));
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
  await writeFile(join(dir, 'README.md'), '# demo\n', 'utf8');
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  await init({ cwd: dir });
  g(['add', '-A']);
  g(['commit', '-qm', 'init claimrail']);
  return { dir, g };
}

test('light：未初始化的仓库静默放行——不在协议里就不产生噪音', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fk-light-plain-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0);
    assert.equal(r.text, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：普通代码改动不拦——设计面之外没有决策卡', async () => {
  const { dir, g } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
    g(['add', '-A']);
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：设计面改动 + 台账仍是模板 → 拦一次；同一份工作第二次放行', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const first = await lightHook({ cwd: dir });
    assert.equal(first.code, 2, first.text);
    assert.match(first.text, /设计面改动未申报/);
    assert.match(first.text, /App\.tsx/);

    const again = await lightHook({ cwd: dir });
    assert.equal(again.code, 0, '同一份工作不该重复拦');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：宿主续轮（stop_hook_active）直接放行', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir, payload: { stop_hook_active: true } });
    assert.equal(r.code, 0);
    assert.equal(r.text, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：当场写了卡片 = 已申报，不拦（卡片是协议路径，只有原始 status 看得见）', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    await mkdir(join(dir, '.claimrail', 'cards'), { recursive: true });
    await writeFile(
      join(dir, '.claimrail', 'cards', '2026-12-15-nav.json'),
      JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [] }),
      'utf8',
    );
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：任务级台账也算申报（--ledger 的批量用法）', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    await writeFile(
      join(dir, '.claimrail', 'decisions-batch.json'),
      JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [] }),
      'utf8',
    );
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：上次提交留着的旧卡不算这次申报（baseline 落后也不误判成已申报）', async () => {
  const { dir, g } = await initializedRepo();
  try {
    await mkdir(join(dir, '.claimrail', 'cards'), { recursive: true });
    await writeFile(
      join(dir, '.claimrail', 'cards', '2026-12-01-old.json'),
      JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [] }),
      'utf8',
    );
    g(['add', '.claimrail/cards/2026-12-01-old.json']);
    g(['commit', '-qm', 'old card']);
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 2, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：历史台账（与上次放行时一字不差）不算这次申报——campus 旧台账不能永久免检', async () => {
  const { dir, g } = await initializedRepo();
  try {
    const ledgerPath = join(dir, '.claimrail', 'decisions.json');
    const historical = JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [], no_fork_reason: '上一批的历史台账' });
    await writeFile(ledgerPath, historical, 'utf8');
    g(['add', '.claimrail/decisions.json']);
    g(['commit', '-qm', 'historical ledger']);
    await writeSnapshot(dir, { at: '2026-11-29T11:03:54.819Z', treeHash: 'old', ledgerHash: ledgerHash(historical) });

    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /设计面改动未申报/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：没有快照时历史台账也不算申报——接上钩子的第一次设计交付不能被静默放过', async () => {
  const { dir, g } = await initializedRepo();
  try {
    const historical = JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [], no_fork_reason: '上一批的历史台账' });
    await writeFile(join(dir, '.claimrail', 'decisions.json'), historical, 'utf8');
    g(['add', '.claimrail/decisions.json']);
    g(['commit', '-qm', 'historical ledger']);

    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 2, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：台账这次改过（内容与上次放行不同）= 申报，放行', async () => {
  const { dir, g } = await initializedRepo();
  try {
    const ledgerPath = join(dir, '.claimrail', 'decisions.json');
    const next = JSON.stringify({ schema: 1, task_class: 'ui-new', forks: [], no_fork_reason: '这一批的申报' });
    await writeFile(ledgerPath, next, 'utf8');
    g(['add', '.claimrail/decisions.json']);
    g(['commit', '-qm', 'new ledger']);
    await writeSnapshot(dir, { at: '2026-11-29T11:03:54.819Z', treeHash: 'old', ledgerHash: 'a'.repeat(64) });

    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：默认台账被改成非模板 = 已申报', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    await writeFile(
      join(dir, '.claimrail', 'decisions.json'),
      JSON.stringify({ schema: 1, task_class: 'refactor', forks: [], no_fork_reason: '只是调整实现' }),
      'utf8',
    );
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：测试夹具不是设计面（.tsx 夹具不触发）', async () => {
  const { dir, g } = await initializedRepo();
  try {
    await mkdir(join(dir, 'test'), { recursive: true });
    await writeFile(join(dir, 'test', 'view.test.tsx'), 'export const fixture = 1;\n', 'utf8');
    g(['add', '-A']);
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 0, r.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：台账被删但初始化过 = 绕开，拦一次并给恢复路径', async () => {
  const { dir } = await initializedRepo();
  try {
    await rm(join(dir, '.claimrail', 'decisions.json'));
    const r = await lightHook({ cwd: dir });
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /台账被删了/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('light：真进程入口——--light 从 stdin 读 payload，退出码 2 且走 stderr', async () => {
  const { dir } = await initializedRepo();
  try {
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default () => null;\n', 'utf8');
    const r = spawnSync(process.execPath, [join(repoRoot, 'src', 'cli.mjs'), 'hook', '--light'], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /设计面改动未申报/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
