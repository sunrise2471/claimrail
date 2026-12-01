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

  // 待重锚：行号已过期、但断言内容还在文件别处的条目。
  // 这类不会拦交付（check 会自动重锚），但它们是"台账正在腐化"的早期信号，
  // 值得在 status 里可见——不阻塞，只让人知道有多少指针已经漂了。
  const staleRefs = [];
  if (git === 'repo') {
    for (const fork of value.forks ?? []) {
      const ev = fork.evidence;
      if (!ev || ev.kind !== 'repo' || !Array.isArray(ev.asserts) || !ev.asserts.length) continue;
      const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(String(ev.ref ?? ''));
      if (!m) continue;
      const from = Number(m[2]);
      const to = m[3] === undefined ? from : Number(m[3]);
      let whole;
      try {
        whole = readFileSync(resolve(root, m[1]), 'utf8');
      } catch {
        continue; // 文件没了不算"待重锚"，check 会按真失败拦
      }
      const lines = whole.split(/\r?\n/);
      const window = lines.slice(from - 1, to).join('\n').toLowerCase();
      const ok = ev.asserts.every((a) => window.includes(String(a).toLowerCase()));
      if (ok) continue;
      // 断言还在别处 → 待重锚；完全找不到 → 真失效，由 check 拦，不重复计
      const span = to - from + 1;
      const found = lines.some((_, i) =>
        ev.asserts.every((a) => lines.slice(i, i + span).join('\n').toLowerCase().includes(String(a).toLowerCase())),
      );
      if (found) staleRefs.push(String(ev.ref));
    }
  }
  if (staleRefs.length) {
    warnings.push(`${staleRefs.length} 条证据行号已漂移（断言仍在文件别处）：check 会自动重锚，可择机把 ref 更新为新行号`);
  }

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
    staleRefs,
    git,
    warnings,
  };
  const lines = [
    'claimrail status',
    `台账: ${file} · ${value.task_class ?? '?'} · ${forks} 条分叉 · ${(bytes / 1024).toFixed(1)}KB`,
    `baseline: ${baselineSha ? `${baselineSha.slice(0, 8)}${baselineDate ? ` (${baselineDate})` : ''}${behind === null ? '' : ` · 落后 ${behind} 个提交`}` : '（无）'}`,
    `上次交付: ${last ?? '（无记录）'}`,
    `轻量卡片: ${cards} 张（.claimrail/cards）`,
    ...(staleRefs.length ? [`待重锚: ${staleRefs.length} 条（${staleRefs.slice(0, 3).join('、')}${staleRefs.length > 3 ? ' 等' : ''}）`] : []),
    ...warnings.map((w) => `⚠ ${w}`),
  ];
  return { code: 0, data, text: lines.join('\n') };
}
