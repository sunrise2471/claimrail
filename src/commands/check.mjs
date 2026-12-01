// 交付前的门：check（校验台账）。hook（宿主接线）已拆到 ./hook.mjs——
// 两者是两个关注点，而且放在一起会把本文件推过提交钩子的 20KB 上限。
import { readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { promises as dnsPromises } from 'node:dns';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { validateLedger } from '../schema.mjs';
import { grade, FAN_IN_HIGH } from '../cost.mjs';
import { verifyAll } from '../evidence.mjs';
import { enrich, decide, render } from '../gate.mjs';
import { observe, observeContext, whyUnknown } from '../observe/index.mjs';
import { newestTrackedMtime, changedLines, isChangedLine, resolveRef, diffSince, gitState, gitToplevel, stripHostNoiseDiff } from '../observe/git.mjs';
import { readLog } from '../store.mjs';
import { surfaceFiles } from '../audit.mjs';
import { fetchWithRedirects } from './fetch-guard.mjs';
import { LEDGER_PATH, BASELINE_PATH } from '../paths.mjs';
import { undeclaredBlock, isTemplateLedger, isProtocolPath } from '../undeclared.mjs';

export { readJson, writeBaseline, readBaseline };

// init 记下 HEAD 作为起点。没有它，"先把改动 commit 掉再 check"就能让
// `git diff HEAD` 输出空串，副作用扫描与档位计算一起失明。
async function writeBaseline(cwd) {
  const sha = await resolveRef(cwd, 'HEAD');
  await writeFile(join(cwd, BASELINE_PATH), `${sha ?? ''}\n`, 'utf8');
  return sha;
}

async function readBaseline(cwd) {
  try {
    const sha = (await readFile(join(cwd, BASELINE_PATH), 'utf8')).trim();
    return sha ? await resolveRef(cwd, sha) : null;
  } catch {
    return null;
  }
}

async function readJson(path) {
  try {
    const text = await readFile(path, 'utf8');
    return { ok: true, value: JSON.parse(text), text };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function blockedData({ task_class, undeclared, noForkReason, degraded }) {
  return {
    schema: 1,
    action: 'block',
    task_class,
    total: 0,
    metrics: { interrupts: 0, unverified: 0, violations: 0, optionsCostUnavailable: 0 },
    degraded,
    no_fork_reason: noForkReason ?? null,
    emptyDeclaration: null,
    undeclared,
    overrides: [],
    questions: [],
    unverified: [],
    violations: [],
    notEnabled: [],
  };
}
export function makeCtx({ cwd, allowNet, changed, changedUnknown }) {
  // ref 的落点必须在仓库内：resolve 后与仓库根做前缀比较，越界交 null（→ 证据失败）。
  // schema 只拦了段首的 ../；`a/../../etc/x.png` 这种段中 .. 能逃出仓库（审查实测）。
  // 判定层在 schema 之外再加这道闸：读不到就当证据不成立，绝不读仓库外的东西。
  // 只做词法前缀不够：仓库内的 junction/symlink 可以指向仓库外（Windows junction
  // 无需管理员），所以再对真实路径做一次 containment。
  let realRoot = cwd;
  try {
    realRoot = realpathSync(cwd);
  } catch {
    /* 根目录不存在：下面的词法检查仍会拒绝越界 */
  }
  const safeResolve = (p) => {
    const abs = resolve(cwd, String(p));
    let real = abs;
    try {
      real = realpathSync(abs);
    } catch {
      /* 文件还不存在（fresh 截图/报告）：词法检查足够，后面读取自然失败 */
    }
    const rel = relative(realRoot, real);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    return abs;
  };
  return {
    allowNet,
    lastChangeMs: undefined, // 下面异步补
    // DNS 归并给 verifyPrecedent 用：公网域名解析进内网段时不算独立来源（审查 2026-11-21）。
    // 只在 precedent 档被调用，而那档需要 --allow-net——离线 check 不碰 DNS。
    lookup: dnsPromises.lookup,
    // git 读不出仓库状态时给一句话，repo 档证据按不成立处理（evidence.mjs 消费）。
    changedUnknown,
    // 先干后证：引用本次新增/修改的行，不能算"仓库里本来就这么做"。
    // 没有这一条，写完代码再补一条 repo 证据就能免掉一次提问。
    isChanged: async (file, from, to) => isChangedLine(changed, file, from, to),
    readRange: async (file, from, to) => {
      const abs = safeResolve(file);
      if (!abs) return null;
      try {
        const text = await readFile(abs, 'utf8');
        return text.split(/\r?\n/).slice(from - 1, to).join('\n');
      } catch {
        return null;
      }
    },
    logEntry: async (ref) => {
      const n = Number(/#(\d+)$/.exec(ref)?.[1]);
      if (!Number.isFinite(n)) return null;
      // 走 store.readLog：log 里有坏行时必须报错，不能把"读坏了"谎报成"这条记录不存在"——
      // 后者会让整份偏好 log 坏掉之后，所有 memory 档证据都安静地失效。
      const entry = (await readLog(cwd))[n - 1];
      if (!entry) return null;
      return [entry.what, entry.why].filter(Boolean).join(' → ');
    },
    statFile: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      try {
        return { mtimeMs: (await stat(abs)).mtimeMs };
      } catch {
        return null;
      }
    },
    readReport: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      return (await readJson(abs)).value ?? null;
    },
    // 截图本体的哈希：报告里写了 shot_sha256，这里重算一遍对比——
    // 换一张图或换一份同名报告都会在这一步露馅（落盘链的最后一环）。
    shotHash: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      try {
        return createHash('sha256').update(await readFile(abs)).digest('hex');
      } catch {
        return null;
      }
    },
    fetch: async (url) => fetchWithRedirects(url, allowNet),
  };
}

export async function check({ cwd = process.cwd(), ledger = LEDGER_PATH, unattended = false, allowNet = false, diffText = null, changed = null } = {}) {
  // 台账默认在仓库根。从子目录跑（cwd ≠ 仓库根）时，cwd 下没有就退回仓库根找同一份；
  // `--ledger` 给了绝对路径时按给定的来（resolve 对绝对输入原样返回）。
  const root = (await gitToplevel(cwd)) ?? cwd;
  let ledgerAbs = resolve(cwd, ledger);
  if (!existsSync(ledgerAbs) && cwd !== root) {
    const atRoot = resolve(root, ledger);
    if (existsSync(atRoot)) ledgerAbs = atRoot;
  }
  const raw = await readJson(ledgerAbs);
  if (!raw.ok) return { code: 1, text: `台账读不到或不是合法 JSON：${raw.error}\n（先跑 claimrail init，或把路径传给 --ledger）` };

  const v = validateLedger(raw.value);
  if (!v.ok) {
    // --json 承诺"structured verdict for hosts and scripts"（README）：新用户最常撞的
    // schema 拒收路径也得给结构化 errors，不能塞一坨中文散文进 error 字符串（UX 审查 #8）。
    return {
      code: 1,
      data: { schema: 1, action: 'error', errors: v.errors },
      text: ['台账结构不合规，后续检查没开始：', ...v.errors.map((e) => `  ${e.path} · ${e.msg}`)].join('\n'),
    };
  }

  try {
    const base = await readBaseline(root);
    const changedNow = changed ?? (await changedLines(root, base));
    const git = await gitState(root);

    // 门只在"看得见工作区"时才许认证"没有未申报的改动"。三处看不见：
    // 非 git 仓库、没有 baseline（含 init 跑在没有提交的仓库里留下的空 baseline）、git 本身读不出。
    // 模板台账在这三种状态下以前照样退出 0（审查实测复现），现在必须拦住并说清怎么修。
    // 只拦模板：模型写明 forks / no_fork_reason 的申报仍然有效（降级提示照旧）。
    // 「确实不是仓库」（none）是 BOUNDARIES 写明的显式降级模式，模板放行有既有测试钉住；
    // 要拦的是 repo 里 baseline 缺失 / git 读不出、以及 git 本身用不了（unknown）这三种。
    // none 也算 workVisible，所以这里不用再排除一次。
    const workVisible = git === 'none' || (git === 'repo' && base !== null && changedNow !== null);
    if (!workVisible && (await isTemplateLedger({ cwd: root, ledgerText: raw.text, ledger: raw.value }))) {
      const reason =
        git === 'repo' && base === null
          ? '没有 baseline（init 跑在没有提交的仓库里，或 baseline 被删）：已提交的改动扫不到'
          : 'git 读不出仓库状态：工作区是否改过无从判断（查 GIT_DIR、safe.directory、git 是否可用）';
      const undeclared = { changed: [], changedTotal: 0, reason };
      const data = blockedData({
        task_class: raw.value.task_class,
        undeclared,
        noForkReason: raw.value.no_fork_reason ?? null,
        degraded: git === 'repo' ? null : git === 'none' ? 'no-git' : 'git-unknown',
      });
      return {
        code: 1,
        undeclared: data.undeclared,
        data,
        text: [
          '【未申报 · 无法判断是否已申报】',
          reason,
          '模板台账不能当"已申报"。修法：git 仓库先 commit 一次再跑 claimrail init 补起点；或写明 forks / no_fork_reason。',
        ].join('\n'),
      };
    }

    const ctx = makeCtx({
      cwd: root,
      allowNet,
      changed: changedNow,
      // unknown ≠ none：none 是写明的降级模式，unknown 是环境坏了（GIT_DIR/safe.directory）——
      // 此时"引用的行是不是本次刚写的"无从核实，repo 档证据按不成立处理，不许乐观放行。
      changedUnknown: git === 'unknown'
        ? 'git 读不出仓库状态，无法核实引用的行不是本次刚写的（先干后证失效）——repo 档证据按不成立处理'
        : null,
    });
    ctx.lastChangeMs = (await newestTrackedMtime(root)) ?? undefined;
    // 宿主状态文件的整块 diff 剔掉再往下传：副作用扫描读的是这段文本（不读 ranges），
    // 被跟踪过的宿主文件不改剔的话会拿噪音内容判出 irreversible（审查 2026-11-12）。
    // 保持 null：读不出 diff（非 git 目录）与"diff 是空串"是两回事，前者要报"改动内容取不到"。
    const rawDiff = diffText ?? (await diffSince(root, base));
    const diff = rawDiff == null ? rawDiff : stripHostNoiseDiff(rawDiff);
    const overrides = [];

    // 申报无分叉时的审计线索：台账说没有分叉，而改动落在该类的面上。
    // 只进输出与 --json，不参与 action/退出码——见 src/audit.mjs 顶部的说明。
    // 宿主运行时状态（.mimosa）由 changedLines 在源头剔除（ranges/untracked/renamed 三处），
    // 这里不再二次过滤——一件事只有一个地方负责。
    const touched = changedNow
      ? [...new Set([...changedNow.ranges.keys(), ...changedNow.untracked, ...(changedNow.renamed ?? [])])]
      : [];

    // 未申报：工作区真有改动，台账却还是 init 模板。这是 pilot 里 5/6 的形状——
    // 门以前只校验"已申报"拦截、不写台账就静默放行（2026-11-08 第一性复核）。
    // 台账路径折算成仓库根相对再过滤：台账自己不该出现在"工作区有改动"清单里。
    const ledgerRel = relative(root, ledgerAbs).split(sep).join('/');
    const undeclared = await undeclaredBlock({
      cwd: root,
      ledgerText: raw.text,
      ledger: raw.value,
      changed: touched,
      ledgerPath: ledgerRel,
    });
    if (undeclared) {
      const data = blockedData({
        task_class: raw.value.task_class,
        undeclared,
        noForkReason: raw.value.no_fork_reason ?? null,
        degraded: git === 'repo' ? null : git === 'none' ? 'no-git' : 'git-unknown',
      });
      return { code: 1, undeclared, data, text: undeclared.text };
    }

    // 改动面：门这次到底看见了什么。通过态也列出来——被拦态有清单、通过态什么都不列，
    // 用户想知道"门有没有看见我的改动"只能自己设计实验（UX 审查 #4）。
    // 协议文件与台账自身不算改动。
    const workFiles = touched.filter((f) => !isProtocolPath(f) && f !== ledgerRel);
    const auditFiles = raw.value.forks.length === 0
      ? surfaceFiles(raw.value.task_class, touched.filter((f) => !isProtocolPath(f)))
      : [];
    const emptyDeclaration = auditFiles.length
      ? {
          reason: raw.value.no_fork_reason ?? null,
          touched: auditFiles.slice(0, 5),
          touchedTotal: auditFiles.length,
        }
      : null;
    // 非 git 目录：三个代价输入一个都取不到 → 每条分叉都判 high。必须一次说清，
    // 否则"降级模式"在报告里跟"实测出的高代价"长得一模一样。
    // 也别把"半瞎"说成"全瞎"：repo 档在 git 之外仍读得了文件与行号，真正丢掉的是
    // "先干后证"（判断引用的行是不是本次刚写的，那一步要 git）。
    const gitRepo = git === 'repo';
    if (git === 'none') {
      overrides.push(
        '⚠ 非 git 目录（降级模式）：fanIn / published / irreversible 三项都取不到，所有分叉按 high 处理——这是保守默认，不是实测结果；repo 类证据仍验得了"文件里确实有这些字"，但验不了"先干后证"（引用的行是不是本次刚写的）',
      );
    } else if (git === 'unknown') {
      // "仓库读不出来"和"这里不是仓库"要分开说：后者该 git init，前者该查环境
      overrides.push(
        '⚠ git 读不出仓库状态（这不等于"这里不是 git 仓库"：查 GIT_DIR、safe.directory、git 是否可用）：三项代价输入都取不到，所有分叉按 high 处理；repo 档的"先干后证"也一并失效——引用本次刚写行的证据按不成立处理',
      );
    }
    // 这一句只在真仓库里成立：没有仓库时说"没跑过 init"会把人指错方向
    if (gitRepo && !base && diffText === null) {
      overrides.push('⚠ 没有 baseline（没跑过 claimrail init，或仓库当时没有提交）：本次只比较 HEAD 之后的改动，已提交的内容扫不到');
    }

    const verifications = await verifyAll(raw.value, ctx);
    // 探测整份共享：tag/remote/diff 扫描与副作用只做一次，fan-in 按 target 缓存。
    // 每条分叉仍拿到真实 Observation——cost 不许因"有证据"退化成 high（会污染排序）。
    // 提速来自共享，不来自跳过：120 条全证据台账 1.17s（旧实现同规模约 140s）。
    const obsCtx = await observeContext({ cwd: root, diffText: diff, changed: changedNow, base });
    const observations = [];
    for (const fork of raw.value.forks) {
      const obs = await observe(fork.target, { context: obsCtx });
      observations.push(obs);
      // 申报 low 而程序算出 high：覆写并摊开原因——这一步不留痕迹就等于没拦。
      // 三种 high 的来源要分开说：读不到值、已发布/有副作用、引用数达到门槛。
      // 只拼后两种会漏掉 fan-in（2026-11-08 实测：冒号后空白，照着它查不到 fan-in）。
      if (fork.cost_if_wrong === 'low' && grade(obs) === 'high') {
        const missing = whyUnknown(obs, { gitRepo });
        const hit = [...obs.published ?? [], ...obs.irreversible ?? []];
        const reasons = missing.length
          ? missing
          : [
              ...(hit.length ? [`已推送/已发布或有副作用：${hit.join('、')}`] : []),
              ...(typeof obs.fanIn === 'number' && obs.fanIn >= FAN_IN_HIGH
                ? [`引用数 ${obs.fanIn} 处达到 ${FAN_IN_HIGH} 的门槛`]
                : []),
            ];
        overrides.push(`${fork.fork}：申报 low → 程序 high（${reasons.join('；') || '程序判 high'}）`);
      }
    }

    // 规则四的代价数据必须由程序逐候选算出来。
    // 只在证据不成立时才算（有证据的贵做法是知情决定），也省掉一半 git grep。
    const optionsCosts = [];
    for (const [i, fork] of raw.value.forks.entries()) {
      if (verifications[i]?.ok) {
        optionsCosts.push(null);
        continue;
      }
      const opts = fork.options ?? [];
      const targets = opts.map((o) => (typeof o === 'string' ? null : o?.target ?? null));
      if (!opts.length || targets.some((t) => !t)) {
        optionsCosts.push(null); // 不齐 → 不判，由 gate 报"未启用"，绝不拿半截数据下结论
        continue;
      }
      const costs = {};
      for (const o of opts) {
        costs[o.label] = grade(await observe(o.target, { context: obsCtx }));
      }
      optionsCosts.push(costs);
    }

    const d = decide(enrich(raw.value, { observations, verifications, optionsCosts }), {
      humanPresent: !unattended,
      // reviewer 抽查"哪个类别从来不长分叉"靠的就是这个字段，不能只校验不显示
      noForkReason: raw.value.no_fork_reason ?? null,
    });

    // 结构化判定：宿主与脚本该拿这个（调研自 craft-anything 的 MCP/结构化证据面）。
    // 文本只是同一份数据的视图；两边永远来自同一次 decide()，不各算一遍。
    const item = (f) => ({
      fork: f.fork,
      picked: f.picked,
      options: f.options ?? [],
      cost: f.cost ?? null,
      why: f.evidenceWhy ?? '',
      where: f.where ?? null,
    });
    const data = {
      schema: 1,
      action: d.action,
      task_class: raw.value.task_class,
      total: d.total,
      metrics: d.metrics,
      degraded: git === 'repo' ? null : git === 'none' ? 'no-git' : 'git-unknown',
      // 审计面要能用脚本消费："为什么申报无分叉"以前只在文本视图里
      no_fork_reason: raw.value.no_fork_reason ?? null,
      emptyDeclaration,
      overrides,
      questions: d.questions.map(item),
      unverified: d.unverified.map(item),
      violations: d.violations.map((f) => ({ ...item(f), rule: f.rule, cheaper: f.cheap })),
      notEnabled: d.notEnabled.map(item),
      // 改动面进 JSON：宿主/脚本要知道门看见了什么，不用再做实验（UX 审查 #4）
      changedFiles: workFiles,
    };

    return {
      code: d.action === 'proceed' ? 0 : 1,
      // 兼容旧调用方：unverified 保留平铺的一份（hook 与既有测试按它判断）
      unverified: d.unverified.map((f) => ({ fork: f.fork, picked: f.picked, why: f.evidenceWhy })),
      data,
      text: [
        `任务类型 ${raw.value.task_class} · 分叉 ${d.total} 条 · 需你定 ${d.metrics.interrupts} 条 · 未验证 ${d.metrics.unverified} 条`,
        ...(overrides.length ? ['【程序覆写档位】', ...overrides.map((o) => `  ${o}`)] : []),
        render(d),
        ...(workFiles.length
          ? [
              `改动面 ${workFiles.length} 个文件：${workFiles.slice(0, 5).join('、')}${
                workFiles.length > 5 ? `（另有 ${workFiles.length - 5} 个）` : ''
              }`,
            ]
          : []),
        ...(emptyDeclaration
          ? [
              `【申报无分叉的审计项 · 本次改动落在 ${raw.value.task_class} 的面上】`,
              '  不拦交付：程序判不了"有没有分叉"，只把"申报无分叉却动了这类文件"记下来供抽查',
            ]
          : []),
        d.action === 'proceed' ? '✓ 可以交付' : `✗ 交付被拦住（${d.action}）`,
      ].join('\n'),
    };
  } catch (err) {
    // check 是全函数：log 损坏、读不到文件这类必须报非零并说清原因，
    // 不能抛出去让"跑坏了"和"跑过且通过"混成同一种沉默
    return { code: 1, text: `检查没跑完：${err.message}` };
  }
}
