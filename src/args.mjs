// 参数解析与帮助。从 cli.mjs 拆出来：cli.mjs 被 20KB 提交钩子拒收，
// 而这两块不碰台账、不碰 git，独立成文件不引入第二份实现。
import { join } from 'node:path';

import { LEDGER_PATH } from './paths.mjs';

const COMMANDS = ['init', 'check', 'card', 'status', 'baseline', 'web', 'hook', 'record', 'rules', 'invalidate', 'skill'];

// 帮助。新用户第一屏就是 `claimrail --help`；没有它，拼错命令的人会看到"台账读不到"。
const HELP = [
  'claimrail —— 让 AI 的选择留下痕迹：决策台账 + 程序算代价 + 可回验证据',
  '',
  '用法：claimrail <命令> [选项]',
  '',
  '命令：',
  '  init                        建 .claimrail/decisions.json、补 .gitignore、在 AGENTS.md 写指路段、记 baseline',
  '  check [台账路径] [--json]   交付前校验。退出码 0 放行 / 1 拦住；--json 输出结构化判定',
  '  card <卡片.json> [--json]   单页决策卡：只检查 1–20 个关键分叉，不检查仓库级未申报',
  '  status [台账路径] [--json]  台账健康度：分叉数、baseline 年龄、上次交付、轻量卡片数',
  '  baseline [show|advance] [--to <rev>] [--force]  查看/推进 baseline（advance 默认 HEAD）',
  '  web --url <地址>            双视口截图 + 五项几何检查：滚动条压字/触摸目标/对比度/焦点可见/底栏遮挡（需 playwright）',
  '  hook [--light]              宿主钩子（从 stdin 读事件）：--light 只在设计面改动未申报时拦一次',
  '  record --key <类别> --what <要什么> [--why <为什么>] [--anchor]   记一次否决；--anchor 记参照物（照它做，不参与升格）',
  '  rules                      现行规则 + 原始否决 + 来源',
  '  invalidate <key 或 r:key>  作废一条规则（原始 log 不动）',
  '  skill [--en]                打印完整协议（中文默认；--en 打印英文版；从安装包自身读，不依赖目标仓库的 node_modules）',
  '',
  '选项：',
  '  --cwd <目录>      在指定目录工作（默认当前目录）',
  '  --ledger <路径>   台账路径（默认 .claimrail/decisions.json）',
  '  --unattended      无人值守：高代价无证据时 halt 而不是 block',
  '  --to <rev>        baseline advance 的目标提交（默认 HEAD）',
  '  --force           baseline advance 时忽略未提交改动（危险，默认拒绝）',
  '  --allow-net       precedent / web 两档要真回访时必须显式打开（外发查询）',
  '  --viewport <列表> web 的视口，默认 390x700,1280x800',
  '  --state <文件>    web 的 Playwright storageState（登录态）',
  '  --out <目录>      web 的截图输出目录（相对仓库根；仓库外路径报错）',
  '  --name <前缀>     web 的截图文件名前缀（默认按 URL 指纹生成）',
  '  --no-pixel        web 跳过像素补背景采样（对比度覆盖率会降）',
  '  --json            check 输出结构化判定（JSON），供宿主/脚本消费；文本只是视图',
  '',
  '退出码：0 放行 / 1 拦住（含参数错误）/ 2 仅 hook：拦住并续一轮',
].join('\n');

export async function help() {
  return { code: 0, text: HELP };
}

// parse() 把拼错的命令放在 flags.unknown（handler 收到的就是整个 flags），
// 所以这里读 unknown；`command` 是给直接调用者留的别名。
export async function unknownCmd({ unknown, command } = {}) {
  const name = unknown ?? command ?? '';
  return {
    code: 1,
    text: [`没有这个命令：${name}`, '', HELP, '', '查看命令：claimrail --help'].join('\n'),
  };
}

export function parse(argv) {
  const first = argv[0];
  const isHelp = first === '--help' || first === '-h' || first === 'help' || argv.includes('--help') || argv.includes('-h');
  if (isHelp) return { cmd: 'help', start: 0, flags: {} };
  // 拼错的命令不许静默退化成 check：check 会去读一份叫 "chekc" 的台账，报"读不到"，
  // 用户会以为自己少建了文件。没有命令（空 argv）才是 check。
  const known = COMMANDS.includes(first);
  const cmd = first === undefined ? 'check' : known ? first : 'unknown';
  const opts = { cmd, start: known ? 1 : 0 };
  const flags = {
    cwd: process.cwd(),
    ledger: LEDGER_PATH,
    unattended: false,
    allowNet: false,
    action: undefined,
    to: 'HEAD',
    force: false,
    url: undefined,
    state: undefined,
    viewport: '390x700,1280x800',
    out: join('.claimrail', 'shots'),
    name: undefined,
    key: undefined,
    what: undefined,
    why: undefined,
    anchor: false,
    en: false,
    pixel: true,
    light: false,
    json: false,
    unknown: cmd === 'unknown' ? first : undefined,
    unknownFlags: [],
  };
  let ledgerGiven = false;
  for (let i = opts.start; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cwd') flags.cwd = argv[++i];
    else if (a === '--ledger') {
      flags.ledger = argv[++i];
      ledgerGiven = true;
    } else if (a === '--unattended') flags.unattended = true;
    else if (a === '--allow-net') flags.allowNet = true;
    else if (a === '--to') flags.to = argv[++i];
    else if (a === '--force') flags.force = true;
    else if (a === '--url') flags.url = argv[++i];
    else if (a === '--state') flags.state = argv[++i];
    else if (a === '--viewport') flags.viewport = argv[++i];
    else if (a === '--out') flags.out = argv[++i];
    else if (a === '--name') flags.name = argv[++i];
    else if (a === '--no-pixel') flags.pixel = false;
    else if (a === '--key') flags.key = argv[++i];
    else if (a === '--what') flags.what = argv[++i];
    else if (a === '--why') flags.why = argv[++i];
    else if (a === '--anchor') flags.anchor = true;
    else if (a === '--en') flags.en = true;
    else if (a === '--light') flags.light = true;
    else if (a === '--json') flags.json = true;
    else if (a.startsWith('--')) flags.unknownFlags.push(a);
    else {
      // check/card/status 的位置参数是台账；baseline 的是 show|advance；invalidate 是被废的 key
      if ((cmd === 'check' || cmd === 'card' || cmd === 'status') && !ledgerGiven) {
        flags.ledger = a;
        ledgerGiven = true;
      } else if (cmd === 'baseline' && !flags.action) flags.action = a;
      else if (cmd === 'invalidate' && !flags.key) flags.key = a;
    }
  }
  return { ...opts, flags };
}
