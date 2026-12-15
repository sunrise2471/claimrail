// 台账健康度：让“这个仓库的 claimrail 现在贵不贵”一眼可见。
// 不跑 check、不访问网络；只读本地文件与 git 元数据，毫秒级。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { LEDGER_PATH, SNAPSHOT_PATH } from '../paths.mjs';
import { gitRaw, gitState, gitToplevel, resolveRef } from '../observe/git.mjs';
import { assertShape, findAnchor, parseRepoRef } from '../evidence.mjs';
import { makeCtx, readBaseline } from './check.mjs';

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
  // 与 check 共用 evidence.mjs 的 findAnchor/parseRepoRef：唯一命中才算"会自动重锚"，
  // 多处命中或断言消失时 check 会真拦，不能在这里报成"可自动修复"（2026-12-15 审查）。
  // 读文件走 makeCtx 的 safeResolve：台账损坏时不许把 status 变成仓库外读文件的入口。
  const staleRefs = [];
  const blockedRefs = [];
  if (git === 'repo') {
    const ctx = makeCtx({ cwd: root, allowNet: false });
    for (const fork of value.forks ?? []) {
      const ev = fork.evidence;
      if (!ev || ev.kind !== 'repo') continue;
      // check 会在 assertShape 拒掉坏断言；status 不猜——非字符串断言会让 findAnchor 崩，
      // 短断言会把"check 早就拒了"误报成"待重锚/会拦"（2026-12-15 复审）。
      if (assertShape(ev.asserts)) continue;
      const loc = parseRepoRef(ev.ref);
      if (!loc) continue;
      const whole = await ctx.readWholeFile(loc.file);
      if (typeof whole !== 'string') continue; // 文件没了不算"待重锚"，check 会按真失败拦
      const lines = whole.split(/\r?\n/);
      const window = lines.slice(loc.from - 1, loc.to).join('\n').toLowerCase();
      if (ev.asserts.every((a) => window.includes(String(a).toLowerCase()))) continue;
      const hits = findAnchor(lines, ev.asserts, loc.to - loc.from + 1);
      if (hits.length === 1) staleRefs.push(String(ev.ref));
      else blockedRefs.push(String(ev.ref));
    }
  }
  if (staleRefs.length) {
    warnings.push(`${staleRefs.length} 条证据行号已漂移（断言仍在文件别处）：check 会自动重锚，可择机把 ref 更新为新行号`);
  }
  if (blockedRefs.length) {
    warnings.push(`${blockedRefs.length} 条证据行号已漂移且无法唯一重锚（check 会拦）：${blockedRefs.slice(0, 3).join('、')}${blockedRefs.length > 3 ? ' 等' : ''}`);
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
    blockedRefs,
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
