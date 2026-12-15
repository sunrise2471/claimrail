// 单页决策卡：轻量模式的核心入口。
//
// 不是仓库级交付门：不检查 undeclared、不读 baseline、不要求整个仓库的 diff。
// 只做三件事：结构校验 → 证据回验 → 把 1–3 个关键分叉排成一页给人看。
// “关键”由台账本身声明（高代价/不可逆/用户可见），这里只负责把未解决项暴露出来。
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { validateLedger } from '../schema.mjs';
import { verifyAll } from '../evidence.mjs';
import { observe, observeContext } from '../observe/index.mjs';
import { enrich, decide } from '../gate.mjs';
import { changedLines, diffSince, gitState, gitToplevel, newestTrackedMtime, stripHostNoiseDiff } from '../observe/git.mjs';
import { makeCtx, computeOptionsCosts } from './check.mjs';

const MAX_CARD_FORKS = 20;

function readCardFile(file) {
  try {
    return { ok: true, text: readFileSync(file, 'utf8') };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function card({ cwd = process.cwd(), ledger, allowNet = false } = {}) {
  if (!ledger) {
    return { code: 1, text: '用法：claimrail card <卡片.json> [--allow-net] [--json]' };
  }

  const root = (await gitToplevel(cwd)) ?? cwd;
  // 卡片路径与 check 一致：从子目录给相对路径时，先找 cwd，再退回仓库根。
  let file = resolve(cwd, ledger);
  if (!existsSync(file) && cwd !== root && !isAbsolute(ledger)) {
    const atRoot = resolve(root, ledger);
    if (existsSync(atRoot)) file = atRoot;
  }

  const raw = readCardFile(file);
  if (!raw.ok) return { code: 1, text: `卡片读不到或不是合法 JSON：${raw.error}` };

  let value;
  try {
    value = JSON.parse(raw.text);
  } catch (err) {
    return { code: 1, text: `卡片不是合法 JSON：${err.message}` };
  }

  const v = validateLedger(value);
  if (!v.ok) {
    return {
      code: 1,
      data: { schema: 1, action: 'error', errors: v.errors },
      text: ['卡片结构不合规，未开始检查：', ...v.errors.map((e) => `  ${e.path} · ${e.msg}`)].join('\n'),
    };
  }
  if ((value.forks ?? []).length > MAX_CARD_FORKS) {
    return {
      code: 1,
      text: `单页卡最多 ${MAX_CARD_FORKS} 个分叉（当前 ${value.forks.length} 条）。这不是设计批次台账：把关键决策拆成多张卡，或改用 claimrail check 的任务级台账。`,
    };
  }

  try {
    const git = await gitState(root);
    const base = git === 'repo' ? 'HEAD' : null;
    const changed = git === 'repo' ? await changedLines(root, base) : null;
    const rawDiff = git === 'repo' ? await diffSince(root, base) : null;
    const diff = rawDiff === null ? null : stripHostNoiseDiff(rawDiff);
    const ctx = makeCtx({
      cwd: root,
      allowNet,
      changed,
      changedUnknown: git === 'unknown'
        ? 'git 读不出仓库状态，无法核实引用的行不是本次刚写的（先干后证失效）——repo 档证据按不成立处理'
        : null,
    });
    ctx.lastChangeMs = (await newestTrackedMtime(root)) ?? undefined;

    const verifications = await verifyAll(value, ctx);
    const obsCtx = await observeContext({ cwd: root, diffText: diff, changed, base });
    const observations = [];
    for (const fork of value.forks ?? []) {
      observations.push(await observe(fork.target, { context: obsCtx }));
    }
    // 防塌缩检查在轻量卡里同样要生效：只验分叉证据、不算候选代价，
    // 会让"申报 low、候选实际更贵"的分叉静默拿到 ✓。
    const optionsCosts = await computeOptionsCosts(value.forks ?? [], { verifications, obsCtx });

    const enriched = enrich(value, { observations, verifications, optionsCosts });
    const d = decide(enriched, { humanPresent: true, noForkReason: value.no_fork_reason ?? null });
    const data = {
      schema: 1,
      action: d.action,
      task_class: value.task_class,
      total: d.total,
      metrics: d.metrics,
      no_fork_reason: value.no_fork_reason ?? null,
      questions: d.questions,
      unverified: d.unverified,
      violations: d.violations,
      notEnabled: d.notEnabled,
      forks: enriched.map((f) => ({
        fork: f.fork,
        picked: f.picked,
        options: f.options,
        cost: f.cost,
        evidenceOk: f.evidenceOk,
        evidenceWhy: f.evidenceWhy,
        where: f.where,
      })),
    };

    const lines = [
      `【关键决策卡】${value.task_class} · ${d.total} 个关键分叉 · 需你定 ${d.metrics.interrupts} 条 · 未验证 ${d.metrics.unverified} 条`,
    ];
    for (const [i, f] of enriched.entries()) {
      const flag = f.evidenceOk ? '有证据' : f.cost === 'high' ? '需你定' : '未验证';
      lines.push(`${i + 1}. ${f.fork}${f.where ? ` · ${f.where}` : ''}`);
      lines.push(`   候选 ${f.options.join(' | ')} → 已选 ${f.picked}`);
      lines.push(`   代价 ${f.cost} · ${flag} · ${f.evidenceWhy}`);
    }
    if (value.forks.length === 0) {
      lines.push(`无分叉申报：${value.no_fork_reason ?? ''}`.trim());
    }
    if (d.violations.length) {
      lines.push(`【被规则拦住 ${d.violations.length} 条】`);
      for (const v of d.violations) {
        lines.push(`  ${v.fork}：${v.rule}（程序算出更便宜的候选是 ${v.cheap}）`);
      }
    }
    if (d.notEnabled.length) {
      lines.push(`⚠ ${d.notEnabled.length} 条无证据分叉的候选代价未算出（候选缺 target），防塌缩检查未启用`);
    }
    lines.push(d.action === 'proceed' ? '✓ 可以继续' : '✗ 有待你定的关键决策——先问完再动手');
    return { code: d.action === 'proceed' ? 0 : 1, data, text: lines.join('\n') };
  } catch (err) {
    return { code: 1, text: `卡片检查没跑完：${err.message}` };
  }
}
