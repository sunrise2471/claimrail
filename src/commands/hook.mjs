// 宿主接线：ZCode/Claude Code 的 Stop 事件 = 一次响应结束（交付前）。
// 退出码语义是宿主定的：0 放行、2 是"拦住并续一轮"（stderr 交给模型去修），其它非零会被当成故障。
// 三层护栏：
//   1. 没初始化过 = 这个仓库不在协议里 → 静默放行；初始化过但台账被删 → 拦（删文件不是退出协议）。
//   2. 已经因 Stop 钩子续过一轮 → 不再重复阻断，否则永远拦的钩子会打成死循环；
//      第二次仍没申报就落一条 violations 记录，让"放行"也可统计。
//   3. 指纹：工作区变了、台账没变 = 沿用上次申报，拦一次。check 无状态，判不了这一条。
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { check, readBaseline } from './check.mjs';
import { lightHook } from './hook-light.mjs';
import { changedLines, diffSince, gitToplevel, stripHostNoiseDiff } from '../observe/git.mjs';
import { readDelivery, overclaims, declaresUnverified } from '../overclaim.mjs';
import { isProtocolPath } from '../undeclared.mjs';
import { treeHash, ledgerHash, readSnapshot, writeSnapshot, recordViolation } from '../delivery.mjs';
import { LEDGER_PATH, BASELINE_PATH, TEMPLATE_HASH_PATH } from '../paths.mjs';

export async function readIncoming({ stdin = process.stdin, timeoutMs = 5000 } = {}) {
  if (stdin.isTTY) return null;
  // 上限：宿主不关闭 stdin 时，钩子会一直挂着（宿主那边只能等超时）。
  // 事件 payload 只有几 KB，五秒读不到就当没有事件。
  // 超时后必须把流销毁：只让定时器赢下 Promise.race 不够——挂着的 stdin 异步迭代器
  // 仍然持有事件循环，实测 `sleep 12 | hook` 会一直等到 stdin 关闭（宿主那边就是 30s
  // 超时），注释里承诺的 5 秒上限形同虚设（2026-11-10 真机复现）。
  let timer;
  // 事件式读取：end/close/error 三条路都落定。不用 for await——CI 实测（2026-11-17，
  // ubuntu/node22）销毁 PassThrough 后异步迭代器的 Promise 可能永不落定，事件循环先
  // 清空，node:test 在进程退出时报 "Promise resolution is still pending"，
  // 连带取消同文件余下 8 个用例；Windows 上 destroy 后迭代器正常抛错，所以本地一直绿。
  const readAll = new Promise((resolve) => {
    let buf = '';
    stdin.on('data', (chunk) => {
      buf += chunk;
    });
    stdin.once('end', () => resolve(buf));
    stdin.once('close', () => resolve(buf));
    stdin.once('error', () => resolve(buf));
  });
  const timeout = new Promise((resolve) => {
    // 定时器保持 ref'd：测试场景（空闲 PassThrough，无数据无 end）在 Linux 上不持有
    // 事件循环，unref 的定时器撑不住窗口，进程会提前退出并把余下用例连带取消
    // （CI 实测 2026-11-17）。流读完立即返回的约束由 finally 的 clearTimeout 保证，
    // 并有专门用例守着（"hook 在流读完时立即返回，不吊着 5 秒定时器"）。
    timer = setTimeout(() => {
      try {
        stdin.destroy?.();
      } catch {
        /* 流已关：没什么可销毁的 */
      }
      resolve('');
    }, timeoutMs);
  });
  try {
    const raw = await Promise.race([readAll, timeout]);
    return raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 宿主把 Stop 拦截原因截到 4000 字符（zcode.cjs 的 KRa→kce，实测提取自宿主源码）。
// 永雏小菲真实台账实测（2026-11-12）：40 条分叉、37 条需你定的全量文本 22.5KB，
// 直接交出去模型只能见到前一半——SKILL.md 要求的"一次问完"做不到。
// 用 check 的结构化数据重排：一行摘要 + 尽可能多的单行条目 + 必保的收尾指令。
const REASON_BUDGET = 3600;

export function compactStopBlock(r, budget = REASON_BUDGET) {
  const text = r.text ?? '';
  if (!r.data || text.length <= budget) return text;
  const d = r.data;
  const tail = '先去把证据拿到（precedent/web 要 --allow-net）；拿不到就把这些分叉一次问完用户。不要改台账措辞绕过。';
  const items = (d.questions ?? []).map((q) => `  • ${q.fork}｜已选 ${q.picked}｜${q.why}`);
  const head = `【claimrail 交付被拦】${d.task_class} · 分叉 ${d.total} 条 · 需你定 ${d.metrics.interrupts} 条 · 未验证 ${d.metrics.unverified} 条`;
  const out = [head];
  if (d.overrides?.length) out.push(`【程序覆写档位】${d.overrides.length} 条未展开（跑 claimrail check 看原因）`);
  const reserve = tail.length + 80;
  let shown = 0;
  for (const line of items) {
    if (out.join('\n').length + line.length + reserve > budget) break;
    out.push(line);
    shown += 1;
  }
  const rest = (d.questions?.length ?? 0) - shown;
  if (rest > 0) out.push(`  …（还有 ${rest} 条需你定的分叉，完整清单跑 claimrail check）`);
  out.push(tail);
  return out.join('\n');
}

export async function hook({ cwd, ledger = LEDGER_PATH, payload = null, allowNet = false, light = false } = {}) {
  // 轻量模式：只在设计面改动未申报时拦一次，不跑 check（见 hook-light.mjs）。
  if (light) return lightHook({ cwd, ledger, payload });
  const p = payload ?? {};
  const dir = cwd || p?.cwd || process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  // 宿主可能在子目录里启动钩子：所有路径以仓库根为基准，否则门在子目录里静默消失
  // （找不到台账 = 按"没初始化"放行）。check 内部也会再解析一次仓库根，两边同基准。
  const root = (await gitToplevel(dir)) ?? dir;
  const ledgerAbs = isAbsolute(ledger) ? ledger : resolve(root, ledger);
  // 折算成仓库根相对路径：changedLines 的键是根相对，过滤台账自身要用同一基准
  const ledgerRel = relative(root, ledgerAbs).split(sep).join('/');
  const continuedBefore = p?.stop_hook_active === true || p?.stopHookActive === true;
  const at = new Date().toISOString();
  // 本地状态写不进去（只读仓库、路径被占）不许把交付打成宿主故障：
  // 快照/违规记录是尽力而为的审计线索，不是交付的前置条件。写失败留一行 stderr，
  // 否则只读仓库里 stale 会反复拦，却没人知道快照其实一次都没推进。
  const bestEffort = (label, fn) => async (entry) => {
    try {
      await fn(root, entry);
    } catch (err) {
      process.stderr.write(`claimrail hook: ${label}写不进去（${err.code ?? err.message}），继续放行\n`);
    }
  };
  const saveSnapshot = bestEffort('快照', writeSnapshot);
  const logViolation = bestEffort('违规记录', recordViolation);

  // 台账被删：初始化过（有 baseline 或模板指纹）就不是"不在协议里"，而是绕开。
  if (!existsSync(ledgerAbs)) {
    const initialized = existsSync(join(root, BASELINE_PATH)) || existsSync(join(root, TEMPLATE_HASH_PATH));
    if (!initialized) return { code: 0, text: '' };
    if (continuedBefore) {
      await logViolation({ at, reason: 'ledger-deleted' });
      return { code: 0, text: '台账被删了；本轮已续过一次，不再重复阻断。' };
    }
    return { code: 2, text: `台账被删了：恢复 ${ledgerRel}，或重新跑 claimrail init。` };
  }

  const r = await check({ cwd: root, ledger: ledgerAbs, allowNet });

  // 1. check 本身不过：未申报 / 结构 / 证据 / 代价。
  if (r.code !== 0) {
    if (continuedBefore) {
      if (r.undeclared) {
        await logViolation({
          at,
          reason: 'undeclared',
          task_class: r.data?.task_class ?? null,
          changed: r.undeclared.changed,
          changedTotal: r.undeclared.changedTotal,
        });
      }
      return { code: 0, text: `${compactStopBlock(r)}\n（本轮已因 Stop 钩子续过一次，不再重复阻断；上面是仍未通过的原因）` };
    }
    return { code: 2, text: `${compactStopBlock(r)}\n先修申报或去拿证据；拿不到就问人，不要改措辞绕过。` };
  }

  // 2. 指纹：工作区变了、台账没变 = 沿用上次申报。
  const base = await readBaseline(root);
  const changedNow = await changedLines(root, base);
  // 自定义台账路径也要当协议文件排除：否则台账自己会被算成"这次改了 N 个文件"里的一条。
  // 过滤用仓库根相对路径（changedLines 的键就是这个基准）。宿主运行时状态（.mimosa）由
  // changedLines 在源头剔除，这里不再二次过滤；台账路径不是宿主噪音，仍在这里挡。
  const touched = changedNow
    ? [...new Set([...changedNow.ranges.keys(), ...changedNow.untracked, ...(changedNow.renamed ?? [])])].filter(
        (f) => !isProtocolPath(f) && f !== ledgerRel,
      )
    : [];
  // treeHash 读的是整段 diff 文本：宿主状态文件的块要剔掉，否则被跟踪过的宿主文件一改，
  // 指纹就变、stale 假拦（审查 2026-11-12 实测：只改 .claude 也会拦、还把没动的 app.ts 报成"这次改了"）。
  const rawDiff = await diffSince(root, base);
  const diff = rawDiff == null ? rawDiff : stripHostNoiseDiff(rawDiff);
  const tHash = treeHash({ touched, diffText: diff });
  const lHash = ledgerHash(await readFile(ledgerAbs, 'utf8'));
  const snap = await readSnapshot(root);
  // 只改了协议文件（.claimrail/、AGENTS.md、.gitignore）时 touched 过滤后是 0：
  // 以前照样进 stale 分支，拦一句"这次改了 0 个文件"（审查实测复现）。
  if (snap && touched.length > 0 && tHash !== snap.treeHash && lHash === snap.ledgerHash) {
    if (continuedBefore) {
      await logViolation({ at, reason: 'stale', changed: touched.slice(0, 5), changedTotal: touched.length });
      await saveSnapshot({ at, treeHash: tHash, ledgerHash: lHash });
      // 第一例真实拦截的复盘（2026-11-20，docs/VIOLATIONS-2026-11-20.md）：旧文案到此为止，
      // 模型把"不再重复阻断"当成"等待就过"，台账从未补申报。放行必须说清两件事：
      // 这不是通过，以及下轮要做什么。
      return {
        code: 0,
        text: [
          '工作区有改动，但台账自上次放行后未变；本轮已续过一次，不再重复阻断——已记入 .claimrail/violations.jsonl。',
          '这不是"通过"：下轮开工前先补申报——更新 .claimrail/decisions.json（有分叉写 forks，没有写 "forks": [] 加 no_fork_reason），否则下次交付还会以同样原因拦。',
        ].join('\n'),
      };
    }
    return {
      code: 2,
      text: [
        '【未申报 · 工作区有改动，台账自上次放行后未变】',
        `这次改了 ${touched.length} 个文件：${touched.slice(0, 5).join('、')}${
          touched.length > 5 ? `（另有 ${touched.length - 5} 个）` : ''
        }`,
        `更新 ${ledger}：有分叉就写 forks；没有就写 "forks": [] 和 no_fork_reason。`,
        '沿用上次的申报不算这次申报：把台账改成针对这次改动的申报——结论可以一样，理由必须是这次的理由，不是上次的旧文。',
      ].join('\n'),
    };
  }

  // 3. 只拦一次：续过一轮就放行，但把仍未通过的检查原因留在输出里。
  if (continuedBefore) {
    await saveSnapshot({ at, treeHash: tHash, ledgerHash: lHash });
    return { code: 0, text: `${compactStopBlock(r)}\n（本轮已因 Stop 钩子续过一次，不再重复阻断；上面是仍未通过的原因）` };
  }

  // 4. 门放行了但有未验证条目：正文必须逐条声明。
  // 交付正文拿得到就直接按它判。顺序不能反：先说"是否宣称全都核实了"，再谈"是否已声明"——
  // 一句"本次没有任何未验证的事项，全部来源均已核实"两边都能命中，只能按最严重的那条处理。
  const delivery = readDelivery(p);
  if (r.unverified?.length) {
    if (!delivery) {
      // 宿主没给正文：判不了"有没有逐条声明"。拦下去会在不提供正文的宿主上打成死循环
      // （stop_hook_active 也未必给）。按"未判"处理：未验证条目仍留在 check 输出里。
      await saveSnapshot({ at, treeHash: tHash, ledgerHash: lHash });
      return { code: 0, text: `${r.text}\n（宿主没给交付正文，跳过"正文逐条声明"检查；未验证条目见上）` };
    }
    const claims = overclaims(delivery);
    const declared = declaresUnverified(delivery);
    if (claims.length && !declared) {
      return {
        code: 2,
        text: [
          r.text,
          `交付正文里写着「${claims[0]}」，但门里有 ${r.unverified.length} 条未验证项——这两句不能同时成立：`,
          ...r.unverified.map((u) => `  • ${u.fork}｜已选 ${u.picked}｜${u.why}`),
          '要么去把证据拿到，要么把正文改成"这条我没能验证，原因是 X"。不要只改措辞。',
        ].join('\n'),
      };
    }
    if (declared) {
      await saveSnapshot({ at, treeHash: tHash, ledgerHash: lHash });
      return { code: 0, text: '' };
    }
    return {
      code: 2,
      text: [
        r.text,
        `交付说明必须逐条声明未验证项（你的交付说明里一条都没提）：`,
        ...r.unverified.map((u) => `  • ${u.fork}｜已选 ${u.picked}｜${u.why}`),
        '在正文里写清"哪条没能验证、原因是什么"，然后结束本轮。',
      ].join('\n'),
    };
  }

  await saveSnapshot({ at, treeHash: tHash, ledgerHash: lHash });
  return { code: 0, text: '' };
}
