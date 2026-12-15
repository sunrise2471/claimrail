// 轻量触发：只在"这次动了设计面、却没有任何申报"时拦一次。
//
// 2026-12-01 移除的是全局 Stop 钩子每轮跑完整 check：352 条台账 9m24s、周超时 393 次、
// 86% 的阻断是证据漂移的记账成本。那套机制的问题不是"拦得少"，是"拦得不是时候"——
// 普通重构被拦，campus 的图标重设计与配置面反而漏（AGENTS 指路段在，agent 没读）。
//
// 所以这里只回答三个问题，全部毫秒级：不跑 check、不回验证据、不算代价。
//   1. 这次动的是不是设计面（UI / 文档 / 接口 / 迁移）？
//   2. 这次工作有没有写卡或改台账（历史台账不算）？
//   3. 同一份工作是不是已经拦过？
// 三个都满足才拦一次；其余一律静默放行。没有这个"有用的时候"，它就退回成噪音。
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { surfaceFiles } from '../audit.mjs';
import { isProtocolPath, isTemplateLedger } from '../undeclared.mjs';
import { changedLines, diffSince, gitToplevel, stripHostNoiseDiff } from '../observe/git.mjs';
import { ledgerHash, readSnapshot, treeHash, writeSnapshot } from '../delivery.mjs';
import { readBaseline } from './check.mjs';
import { BASELINE_PATH, LEDGER_PATH, TEMPLATE_HASH_PATH } from '../paths.mjs';

// 触发面与 check 的审计项同一把尺（audit.mjs 的 SURFACES），不另写第二份分类器。
// 唯一补充是迁移目录：它一般不长在 UI/文档/接口路径上，却正好是"高代价 + 不可逆"。
const SURFACE_CLASSES = ['ui-new', 'docs-new', 'api-design'];
const MIGRATIONS = /(^|\/)migrations?\//i;
// 测试夹具不是设计面：改一个 .tsx 夹具不该触发决策卡。
const TEST_PATHS = /(^|\/)tests?(\/|$)|(^|\/)fixtures(\/|$)/i;
// 这次工作里的申报物：卡片，或任务级台账（decisions-<task>.json）。
// 默认 decisions.json 不在这里判——它是否还是 init 模板由 isTemplateLedger 按内容判，
// 按 diff 判会把"init 后提交了指路段"误读成一次申报（baseline 落在 init 提交之前）。
// 只认未提交的申报（status 里有它）：baseline 落后时，"baseline 至今的 diff"会把上周
// 提交的旧卡当成这次申报，轻量钩子就永远不再触发——那是我们要修的假阴性，不是要保的。
// .claimrail 整个目录会被 changedLines 当宿主噪音滤掉，所以这里读原始的 status。
const DECLARATION_PATH = /^\.claimrail\/(?:decisions-[^/]*\.json|cards\/[^/]+\.json)$/i;

const toPosixPath = (p) => String(p).split(sep).join('/');

export async function lightHook({ cwd, ledger = LEDGER_PATH, payload = null } = {}) {
  const p = payload ?? {};
  const dir = cwd || p.cwd || process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  // 宿主可能在子目录里启动钩子：与 check / 完整 hook 一样以仓库根为基准。
  const root = (await gitToplevel(dir)) ?? dir;
  const ledgerAbs = isAbsolute(ledger) ? ledger : resolve(root, ledger);
  const ledgerRel = toPosixPath(relative(root, ledgerAbs));

  // 一轮只拦一次：宿主续轮时 stop_hook_active 为真。先于任何 git 调用返回。
  if (p.stop_hook_active === true || p.stopHookActive === true) return { code: 0, text: '' };

  // 没初始化 = 这个仓库不在协议里，静默放行。台账被删但初始化过 = 绕开。
  if (!existsSync(ledgerAbs)) {
    const initialized = existsSync(join(root, BASELINE_PATH)) || existsSync(join(root, TEMPLATE_HASH_PATH));
    if (!initialized) return { code: 0, text: '' };
    return { code: 2, text: `台账被删了：恢复 ${ledgerRel}，或重新跑 claimrail init。` };
  }

  let ledgerText;
  let ledgerValue;
  try {
    ledgerText = await readFile(ledgerAbs, 'utf8');
    ledgerValue = JSON.parse(ledgerText);
  } catch {
    return { code: 0, text: '' }; // 坏 JSON 交给 check，轻量钩子不越权
  }
  if (!Array.isArray(ledgerValue?.forks)) return { code: 0, text: '' };

  const base = await readBaseline(root);
  const changed = await changedLines(root, base);
  if (!changed) return { code: 0, text: '' }; // git 读不出：不猜，放行

  const all = [...new Set([...changed.ranges.keys(), ...changed.untracked, ...(changed.renamed ?? [])])];
  const touched = all.filter((f) => !isProtocolPath(f) && f !== ledgerRel && !TEST_PATHS.test(f));
  if (!touched.length) return { code: 0, text: '' };

  const rawDiff = await diffSince(root, base);
  const diff = rawDiff == null ? rawDiff : stripHostNoiseDiff(rawDiff);
  const tHash = treeHash({ touched, diffText: diff });
  const lHash = ledgerHash(ledgerText);
  const snap = await readSnapshot(root);
  const saveSnapshot = async () => {
    try {
      await writeSnapshot(root, { at: new Date().toISOString(), treeHash: tHash, ledgerHash: lHash });
    } catch (err) {
      // 快照写不进去（只读仓库）：靠宿主的 stop_hook_active 兜底，不让钩子崩。
      process.stderr.write(`claimrail hook --light: 快照写不进去（${err.code ?? err.message}），本轮只靠宿主防重\n`);
    }
  };

  // 申报一：这次工作里写了卡或任务台账（未提交/刚改过才在 status 里）。
  if ((changed.statusPaths ?? []).some((f) => DECLARATION_PATH.test(f))) {
    await saveSnapshot();
    return { code: 0, text: '' };
  }

  // 申报二：默认台账这次改过。内容与上次放行时相同 = 历史台账，不是这次申报——
  // 历史台账一直算数的话，campus 那种留着一份旧台账的仓库就永远不会触发。
  // 没有快照（刚接上轻量钩子）时同样按"没申报"处理：宁可多问一次，别静默放过第一次。
  if (!(await isTemplateLedger({ cwd: root, ledgerText, ledger: ledgerValue }))) {
    const touchedLedger = (changed.statusPaths ?? []).includes(ledgerRel);
    if (touchedLedger || (snap && lHash !== snap.ledgerHash)) {
      await saveSnapshot();
      return { code: 0, text: '' };
    }
  }

  const hits = [
    ...new Set([...SURFACE_CLASSES.flatMap((c) => surfaceFiles(c, touched)), ...touched.filter((f) => MIGRATIONS.test(f))]),
  ];
  if (!hits.length) return { code: 0, text: '' };

  // 同一份工作只拦一次：工作区指纹没变就不再重复；改出新改动才会再提醒。
  if (snap && tHash === snap.treeHash) return { code: 0, text: '' };
  await saveSnapshot();

  const shown = hits.slice(0, 3).join('、');
  return {
    code: 2,
    text: [
      '【claimrail · 设计面改动未申报】',
      `这次动了 ${hits.length} 个 UI/文档/接口文件：${shown}${hits.length > 3 ? ` 等 ${hits.length} 个` : ''}`,
      '不是要补长台账，二选一即可：',
      '  · 有分叉：写 .claimrail/cards/<日期>-<slug>.json（1–3 条），跑 claimrail card 看单页复核；',
      '  · 确实没有：写 "forks": [] 加 no_fork_reason（卡片或 .claimrail/decisions.json 都行）。',
      '读完协议再动手：claimrail skill。本轮只拦这一次。',
    ].join('\n'),
  };
}
