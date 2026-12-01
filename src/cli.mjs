#!/usr/bin/env node
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { record, recordAnchor, rulesList, rulesText, invalidateRule, readLog, readDenied } from './store.mjs';
import { gitToplevel } from './observe/git.mjs';
import { web } from './commands/web.mjs';
import { card } from './commands/card.mjs';
import { status } from './commands/status.mjs';
import { baselineCmd } from './commands/baseline.mjs';
import { LEDGER_PATH, BASELINE_PATH, TEMPLATE_HASH_PATH } from './paths.mjs';
import { TEMPLATE_TEXT, templateHash } from './template.mjs';
import { parse, help, unknownCmd } from './args.mjs';
import { check, readBaseline, writeBaseline } from './commands/check.mjs';
import { hook, readIncoming } from './commands/hook.mjs';
import { AGENTS_BEGIN, AGENTS_END } from './agents.mjs';

export { parse, help, unknownCmd, LEDGER_PATH, check, hook };


const NOTICE = `数据去向：
  .claimrail/decisions.json  进 git（它是给你 review 的东西）
  memory/log.jsonl、memory/denied.json  不进 git（个人偏好，只在你机器上）
  截图（.claimrail/shots/）      不进 git（真实产品画面）
  登录态（.claimrail/storage.json）不进 git（存的是 cookie，提交进仓库就是泄露凭据）`;

// 光靠技能 description 触发不了（真机实测：设计任务照做、台账一字不写），而宿主一定会读
// 仓库根的 AGENTS.md。所以 init 在这里写一段带 marker 的指路：可幂等、可卸载、不动原内容。
// 标记常量住在 agents.mjs：bench 的 silent 臂要删同一段，两处各写一份字面量会漂移。
// 指路块里刻意不写"去加载 claimrail 技能"：技能要靠 SKILL.md 装进宿主的 skills 目录才算注册，
// npm 安装只把 skill/ 放在包里，不会自动装。写"读技能"会让 agent 去找一个没注册的技能。
// 改成指向包里那个真实存在的文件路径——它一定在，且能直接读。
const AGENTS_BLOCK = [
  AGENTS_BEGIN,
  '## claimrail',
  '',
  '先跑 `claimrail skill` 读协议（它从安装包自身打印，不依赖本仓库的 node_modules）。',
  '关键决策（高代价/不可逆/用户可见）用 `claimrail card <卡片.json>` 做单页复核；',
  '普通重构/bugfix/测试不加载；设计批次/发布前收口才用 `.claimrail/decisions.json` 跑 `claimrail check`。',
  '命令不存在时：到 claimrail 源码目录 npm link，或用 node 直接跑它的 src/cli.mjs。',
  AGENTS_END,
].join('\n');

async function writeAgentsPointer(cwd) {
  const p = join(cwd, 'AGENTS.md');
  const old = existsSync(p) ? await readFile(p, 'utf8') : '';
  if (old.includes(AGENTS_BEGIN)) return '已存在，跳过';
  const body = old.trim() ? `${old.replace(/\n*$/, '')}\n\n${AGENTS_BLOCK}\n` : `${AGENTS_BLOCK}\n`;
  await writeFile(p, body, 'utf8');
  return old.trim() ? '已追加' : '已新建';
}

export async function init({ cwd = process.cwd() } = {}) {
  // 协议是仓库级的：从子目录跑 init，台账/baseline/AGENTS 指路都落在仓库根。
  // 落在子目录里的台账，check 与 hook（都以仓库根为基准）会当成"没初始化"。
  const root = (await gitToplevel(cwd)) ?? cwd;
  await mkdir(join(root, '.claimrail'), { recursive: true });
  const file = join(root, LEDGER_PATH);
  const created = !existsSync(file);
  if (created) await writeFile(file, TEMPLATE_TEXT, 'utf8');
  // 模板指纹：check 用它判"台账是不是一字未动"。存下来而不是每次现算，
  // 是为了模板跨版本变化时，旧仓库仍按 init 当时的模板判。
  await writeFile(join(root, TEMPLATE_HASH_PATH), `${templateHash()}\n`, 'utf8');

  const gi = join(root, '.gitignore');
  const lines = existsSync(gi) ? (await readFile(gi, 'utf8')).split('\n') : [];
  // 只写自己产物所在的目录。曾经还写过 '*.png'：那会把目标仓库里所有真实图片
  // 一起排除在提交之外（静默丢数据），而 init 的本意只是别让截图进库。
  const add = ['memory/log.jsonl', 'memory/denied.json', '.claimrail/shots/', '.claimrail/storage.json', '.claimrail/last-delivery.json', '.claimrail/violations.jsonl'].filter((p) => !lines.includes(p));
  if (add.length) await writeFile(gi, `${lines.join('\n').replace(/\n*$/, '')}\n${add.join('\n')}\n`, 'utf8');

  // baseline 在"文件存在但解析不出 sha"（init 跑在没有提交的仓库里，只写了个空文件）时
  // 也要补写：那个空文件以前永不修复，之后 commit 掉的改动会让模板台账 check 退出 0
  // （实测复现）。有效 baseline 不动——重复 init 不许把起点往前推，那等于把改动洗白。
  const base = (await readBaseline(root)) ?? (await writeBaseline(root));
  const agents = await writeAgentsPointer(root);

  return {
    code: 0,
    text: [
      `${created ? '已建' : '已存在，不动'} ${LEDGER_PATH}`,
      `补进 .gitignore：${add.join('、') || '（无新增）'}`,
      `AGENTS.md：${agents}指路段`,
      base ? `起点记在 ${BASELINE_PATH}：${base.slice(0, 8)}（之后 commit 掉的改动照样会被 check 看到）` : '没找到 HEAD：本次任务请尽早 check，改动一旦提交就无法确定起点',
      '',
      NOTICE,
      '下一步：跑 claimrail skill 读协议（AGENTS.md 指路段也指向它）。',
    ].join('\n'),
  };
}




// 协议文件从安装包自身读：目标仓库可能是 Python/Go，根本没有 node_modules；
// 全局 npm link 也不会在目标仓库里造一个 node_modules/claimrail。指路段指向
// 这个命令，任何安装形态、任何技术栈都能拿到同一份 SKILL.md。
// 中英拆两份：agent 每会话读一遍协议，双语同文件等于白读一半（G2 群体实测最大单笔负担）。
const SKILL_FILE = fileURLToPath(new URL('../skill/SKILL.md', import.meta.url));
const SKILL_EN_FILE = fileURLToPath(new URL('../skill/SKILL.en.md', import.meta.url));

export async function skill({ en = false } = {}) {
  const file = en ? SKILL_EN_FILE : SKILL_FILE;
  try {
    return { code: 0, text: await readFile(file, 'utf8') };
  } catch (err) {
    return { code: 1, text: `读不到协议文件 ${file}：${err.message}（安装包不完整，重新安装 claimrail）` };
  }
}

export async function recordCmd({ cwd = process.cwd(), key, what, why, anchor = false } = {}) {
  if (!key || !what) {
    return { code: 1, text: '用法：claimrail record --key <类别> --what <要什么> [--why <为什么>] [--anchor]' };
  }
  try {
    if (anchor) {
      const { n } = await recordAnchor(cwd, { key, what, why });
      return { code: 0, text: `参照物记为 log#${n}。正向锚点不参与升格，它只用于点名"照这个做"。` };
    }
    const r = await record(cwd, { key, what, why });
    const lines = [`记为 log#${r.n}，key "${key}" 累计命中 ${r.hits} 次`, `现行规则 ${r.rules.length} 条`];
    if (r.hits < 2) lines.push('还没升格——同一条否决要命中满两次才写进规则，一次随口的吐槽不该被永久固化');
    else if (r.promoted) lines.push(`已升格：${r.promoted.rule}  [来源: ${r.promoted.sources.join(',')}]`, `推翻它：claimrail invalidate ${key}`);
    else lines.push(`这条命中满两次了，但被你用 claimrail invalidate ${key} 废过，不会自动复活`);
    return { code: 0, text: lines.join('\n') };
  } catch (err) {
    return { code: 1, text: `没记上：${err.message}` };
  }
}

export async function rulesCmd({ cwd = process.cwd() } = {}) {
  try {
    const [list, entries, denied, text] = await Promise.all([rulesList(cwd), readLog(cwd), readDenied(cwd), rulesText(cwd)]);
    const rejections = entries.filter((e) => (e.kind ?? 'rejection') === 'rejection').length;
    return {
      code: 0,
      text: [
        `现行规则 ${list.length} 条 · 原始否决 ${rejections} 条 · 参照物 ${entries.length - rejections} 条 · 已废 ${denied.length} 个 key`,
        text || '（还没有一条命中满两次，所以现在只有记录、没有规则）',
        ...list.map((r) => `  · 推翻它：claimrail invalidate ${r.key}`),
      ].join('\n'),
    };
  } catch (err) {
    return { code: 1, text: `读不出来：${err.message}` };
  }
}

export async function invalidateCmd({ cwd = process.cwd(), key } = {}) {
  if (!key) return { code: 1, text: '用法：claimrail invalidate <key 或 r:key>' };
  try {
    const { removed, remaining } = await invalidateRule(cwd, key);
    return {
      code: 0,
      text: [
        `已废掉 ${removed.length} 条：${removed.map((r) => r.rule).join('；')}`,
        `原始 log 一条没动，禁用名单写在 memory/denied.json——所以它不会因新的命中自动长回来`,
        `现行规则剩 ${remaining.length} 条`,
      ].join('\n'),
    };
  } catch (err) {
    return { code: 1, text: err.message };
  }
}

const HANDLERS = { init, check, card, status, baseline: baselineCmd, web, hook, record: recordCmd, rules: rulesCmd, invalidate: invalidateCmd, skill, help, unknown: unknownCmd };

// 主模块判断必须比真实路径：Windows 上 pnpm 把包装成 junction、POSIX 上 npm bin 是 symlink，
// Node 按 realpath 解析主模块而 argv[1] 保留链接路径——字符串相等永远不成立，CLI 静默 exit 0。
// 对一个用退出码说话的门，这是最坏形状（审查实测：junction 下 check 无输出退出 0）。
export function isMainEntry(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  const { cmd, flags } = parse(process.argv.slice(2));
  let res;
  try {
    if (flags.unknownFlags?.length) {
      // 拼错的开关以前被静默忽略：`--allow_net` 会让证据悄悄失效，用户还以为开了。
      res = { code: 1, text: `没有这个选项：${flags.unknownFlags.join('、')}\n查看命令：claimrail --help` };
    } else {
      // hook 的 payload 在 stdin：在入口读一次，保持 hook() 本身是纯函数、测试不会挂在等 EOF。
      // cwd 必须留空让 hook() 按 payload.cwd → ZCODE_PROJECT_DIR → process.cwd() 解析：
      // flags.cwd 默认是钩子进程自己的 process.cwd()，直接传下去会把 payload/env 两条路
      // 短路掉——真实复现（2026-11-12 挖日志）：在 forklight 里手动跑 hook、payload 指向
      // 永雏小菲，钩子却去查了 forklight 的台账并静默放行。真实宿主靠 env 兜底才没翻车。
      const args = cmd === 'hook' ? { ...flags, cwd: undefined, payload: await readIncoming() } : flags;
      res = await HANDLERS[cmd](args);
    }
  } catch (err) {
    // 兜底：log 损坏、权限问题这类必须报非零，不能静默当成"跑过了"
    res = { code: 1, text: `没跑成：${err.message}` };
  }
  if (cmd === 'hook') {
    if (res.text) console.error(res.text);
  } else if (flags.json && res.data) {
    // 结构化视图：宿主/脚本消费这份；文本视图仍然保留给人看
    console.log(JSON.stringify(res.data, null, 2));
  } else if (flags.json) {
    // 要求了 JSON 却拿不到结构化结果（例如台账读不到）：照样给 JSON，别混出一段中文
    console.log(JSON.stringify({ schema: 1, error: String(res.text ?? ''), action: 'error' }, null, 2));
  } else {
    console.log(res.text);
  }
  process.exitCode = res.code;
}
