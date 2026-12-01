import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

import { init } from '../src/cli.mjs';
import { baselineCmd } from '../src/commands/baseline.mjs';
import { BASELINE_PATH } from '../src/paths.mjs';

const makeRepo = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cr-baseline-'));
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  g(['init', '-q']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  await writeFile(join(dir, 'a.txt'), '1', 'utf8');
  g(['add', '-A']);
  g(['commit', '-qm', 'c1']);
  return dir;
};

test('baseline advance：工作区干净时推进到 HEAD，旧值可见', async () => {
  const dir = await makeRepo();
  try {
    await init({ cwd: dir });
    await writeFile(join(dir, 'b.txt'), '2', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'c2'], { cwd: dir });
    const r = await baselineCmd({ cwd: dir, action: 'advance' });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /baseline 已推进/);
    const saved = (await readFile(join(dir, BASELINE_PATH), 'utf8')).trim();
    assert.equal(saved.length, 40, saved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('baseline advance：有未提交改动默认拒绝，--force 才放行', async () => {
  const dir = await makeRepo();
  try {
    await init({ cwd: dir });
    await writeFile(join(dir, 'dirty.txt'), 'dirty', 'utf8');
    const r = await baselineCmd({ cwd: dir, action: 'advance' });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /未提交改动/);
    const forced = await baselineCmd({ cwd: dir, action: 'advance', force: true });
    assert.equal(forced.code, 0, forced.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
