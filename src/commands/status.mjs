// 台账健康度：让“这个仓库的 claimrail 现在贵不贵”一眼可见。
// 不跑 check、不访问网络；只读本地文件与 git 元数据，毫秒级。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { LEDGER_PATH, SNAPSHOT_PATH } from '../paths.mjs';
import { gitRaw, gitState, gitToplevel, resolveRef } from '../observe/git.mjs';
import { readBaseline } from './check.mjs';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export async function status({ cwd = process.cwd(), ledger = LEDGER_PATH } = {}) {
  const root = (await gitToplevel(cwd)) ?? cwd;
  let file = resolve(cwd, ledger);
  if (!existsSync(file) && cwd !== root) file = resolve(root, ledger);
  if (!existsSync(file)) {
    return { code: 1, text: `台账读不到：${file}\n先跑 claimrail init，或把路径传给 --ledger。` };
  }

  const value = readJson(file);
  if (!value || !Array.isArray(value.forks)) {
    return { code: 1, text: `台账不是合法 JSON（或没有 forks 数组）：${file}` };
  }

  const forks = value.forks.length;
  const bytes = statSync(file).size;
  const git = await gitState(root);
  const baselineSha = await readBaseline(root).catch(() => null);
  const head = await resolveRef(root, 'HEAD').catch(() => null);
  let baselineDate = null;
  let behind = null;
  if (baselineSha) {
    const d = await gitRaw(['show', '-s', '--format=%ci', baselineSha], root);
    if (d.code === 0) baselineDate = d.stdout.trim().split('\n')[0] || null;
    if (head) {
      const c = await gitRaw(['rev-list', '--count', `${baselineSha}..${head}`], root);
      if (c.code === 0) behind = Number(c.stdout.trim());
    }
  }
  const last = readJson(resolve(root, SNAPSHOT_PATH))?.at ?? null;
  let cards = 0;
  try {
    cards = readdirSync(resolve(root, '.claimrail', 'cards')).filter((f) => f.endsWith('.json')).length;
  } catch {
    /* 没有轻量卡片目录不是错误 */
  }

  const warnings = [];
  if (forks > 50) warnings.push(`分叉 ${forks} 条超过轻量阈值 50：改用任务级卡片，或把历史台账归档`);
  if (!baselineSha && git === 'repo') warnings.push('没有 baseline：跑 `claimrail baseline advance`（或先 init）');
  if (behind !== null && behind > 50) warnings.push(`baseline 落后 ${behind} 个提交：跑 \`claimrail baseline advance\`，否则每次 check 都会把历史算成本次改动`);
  if (git !== 'repo') warnings.push(git === 'none' ? '这里不是 git 仓库：cost 输入会按 high 降级' : 'git 状态读不出来：先查 GIT_DIR / safe.directory');

  const data = {
    schema: 1,
    ledger: file,
    task_class: value.task_class ?? null,
    forks,
    bytes,
    baseline: baselineSha ? { sha: baselineSha, date: baselineDate, behind } : null,
    head,
    last_delivery: last,
    cards,
    git,
    warnings,
  };
  const lines = [
    'claimrail status',
    `台账: ${file} · ${value.task_class ?? '?'} · ${forks} 条分叉 · ${(bytes / 1024).toFixed(1)}KB`,
    `baseline: ${baselineSha ? `${baselineSha.slice(0, 8)}${baselineDate ? ` (${baselineDate})` : ''}${behind === null ? '' : ` · 落后 ${behind} 个提交`}` : '（无）'}`,
    `上次交付: ${last ?? '（无记录）'}`,
    `轻量卡片: ${cards} 张（.claimrail/cards）`,
    ...warnings.map((w) => `⚠ ${w}`),
  ];
  return { code: 0, data, text: lines.join('\n') };
}
