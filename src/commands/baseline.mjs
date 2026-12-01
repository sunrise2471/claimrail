// baseline 生命周期：init 只在第一次记起点，长寿命仓库必须能显式推进。
// 不自动推进：推进 baseline 等于宣布“之前的改动已看过”，必须由人/agent 明确做。
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { BASELINE_PATH } from '../paths.mjs';
import { gitRaw, gitState, gitToplevel, resolveRef } from '../observe/git.mjs';
import { readBaseline } from './check.mjs';

export async function baselineCmd({ cwd = process.cwd(), action = 'show', to = 'HEAD', force = false } = {}) {
  const root = (await gitToplevel(cwd)) ?? cwd;
  const git = await gitState(root);
  if (git !== 'repo') {
    return { code: 1, text: git === 'none' ? '这里不是 git 仓库：baseline 只能在仓库里用' : 'git 读不出来：先查 GIT_DIR / safe.directory' };
  }

  const old = await readBaseline(root).catch(() => null);
  const head = await resolveRef(root, 'HEAD');
  if (action === 'show' || action === undefined) {
    let behind = null;
    if (old && head) {
      const r = await gitRaw(['rev-list', '--count', `${old}..${head}`], root);
      if (r.code === 0) behind = Number(r.stdout.trim());
    }
    return {
      code: 0,
      data: { schema: 1, baseline: old, head, behind },
      text: [
        `baseline: ${old ? old.slice(0, 8) : '（无）'}`,
        `HEAD: ${head ? head.slice(0, 8) : '（读不到）'}`,
        `落后: ${behind === null ? '未知' : `${behind} 个提交`}`,
        old ? '' : '修法：commit 一次后跑 claimrail baseline advance',
      ].filter(Boolean).join('\n'),
    };
  }
  if (action !== 'advance') {
    return { code: 1, text: '用法：claimrail baseline [show|advance] [--to <rev>] [--force]' };
  }

  const target = await resolveRef(root, to || 'HEAD');
  if (!target) return { code: 1, text: `找不到提交：${to || 'HEAD'}` };
  if (!force) {
    const dirty = await gitRaw(['status', '--porcelain=v1', '-z'], root);
    if (dirty.code !== 0) return { code: 1, text: `读不到工作区状态：${dirty.stderr || 'git status 失败'}` };
    if (dirty.stdout.trim()) {
      return {
        code: 1,
        text: [
          '工作区有未提交改动，拒绝推进 baseline——那会把这次改动洗成“历史”，下次 check 就看不见它。',
          '先提交/清理，或确认后加 --force。',
        ].join('\n'),
      };
    }
  }

  await mkdir(join(root, '.claimrail'), { recursive: true });
  await writeFile(join(root, BASELINE_PATH), `${target}\n`, 'utf8');
  return {
    code: 0,
    data: { schema: 1, previous: old, baseline: target },
    text: [
      `baseline 已推进：${old ? old.slice(0, 8) : '（无）'} → ${target.slice(0, 8)}`,
      '这只改变“从哪一刻开始算本次改动”，不会改台账、证据或已交付内容。',
    ].join('\n'),
  };
}
