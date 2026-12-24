# claimrail

> 新用户？先看[产品介绍](docs/INTRO.md)。

[English](README.md) | 中文

claim 是 AI 的声称：它验证过设计、看过截图、照着既有做法来的。rail 是它交付前必须过的那道栏。名字就是机制本身。

规格没写完时，AI 会输出它见过最多的做法，然后交一个看起来已经想清楚的成品。岔路口被走掉了，也没有任何地方记录"这里曾经有过岔路口"。

claimrail 默认只在**关键决策**（高代价、不可逆、用户可见）上出现：AI 用一张单页卡写清楚分叉、候选、选择和依据，程序回验证据；只有设计批次或发布前收口才走完整台账与交付门。

它不教 AI 有品味。它让 AI 在没依据的时候不再伪装成有依据。

## 拦什么

| 声称 | 程序怎么核 |
| --- | --- |
| "业界都这么做" | 回访 ≥3 个独立域名；引文必须出现在页面可见正文，只出现在 `<script>` 里不算 |
| "改回来很容易" | 代价由程序从 fan-in、是否已推到默认分支或打 tag、有无外部副作用算出；模型只能上调 |
| "截图证明没问题" | 截图必须晚于最后一次代码改动；报告里的未判项（`null`）不作数 |
| "参考了仓库里的做法" | 重读 `file:line`；行号过期但断言仍唯一存在时按内容重锚（断言真没了才拦）；本次新增/修改的行不算既有做法 |
| "我记得你否决过 X" | `log#n` 必须存在且内容对得上；行号错位直接报错 |
| "本任务没有分叉" | 台账仍是 `init` 模板而本次 diff 非空 → `check` 退出 1：不写申报就交不出去。写 `forks: []` + `no_fork_reason` 算已申报。若 diff 还落在该类文件面上，`check` 打印审计项（`--json` 的 `emptyDeclaration`）：程序判不了"有没有分叉"，只让逃逸可统计 |

## 用法

当前未发布到 npm（`npm view claimrail` 返回 404）。从源码安装：

```bash
git clone https://github.com/sunrise2471/claimrail.git
cd claimrail && npm install && npm link   # npm link 让 claimrail 命令进 PATH
```

装好后用 `claimrail`；在仓库内开发直接用 `node src/cli.mjs`：

```bash
claimrail init              # 写台账模板 + AGENTS.md 指路段 + 记 baseline
claimrail card .claimrail/cards/2026-12-01-scroll.json   # 单页关键决策卡（1–20 个分叉）
claimrail check             # 交付前校验；退出码 0 才放行；台账仍是模板会拦
claimrail status            # 台账健康度：分叉数 / baseline 年龄 / 上次交付 / 卡片数
claimrail baseline advance  # 批次交付后推进 baseline（默认拒绝脏工作区）
claimrail web --url http://127.0.0.1:5173/   # 双视口截图 + 五项几何检查（需 playwright）
claimrail record --key ui.spacing --what "别用覆盖式滚动条" --why "压住右对齐气泡"
claimrail rules             # 现行规则表 + 原始否决 + 来源
claimrail invalidate <key>  # 作废一条规则；原始 log 一条不动
claimrail skill             # 打印完整协议；任何目标仓库都能用（不依赖 node_modules）
claimrail --help            # 全部命令与选项
```

**轻量模式是默认用法**：`claimrail card` 只做单页关键决策卡，不检查仓库级未申报、不要求 baseline；卡片本身不是交付门。可选的轻量 Stop 钩子（`hook --light`）只在设计面（UI / 文档 / 接口 / 迁移）有改动、且这次工作没写卡也没改台账时拦一次，不跑证据回验（见下文钩子接法）。只有设计批次（`ui-new` / `docs-new` / `api-design`）或发布前收口才用 `.claimrail/decisions.json` + `claimrail check`。

`check --json` 把同一份判定以结构化 JSON 交出去（给宿主和脚本用）——文本只是这份结论的视图，不是第二次计算。

`check` 默认不联网。`card` 也一样：`precedent` / `web` 两**档证据**（不是 `web` 命令）要真回访时加 `--allow-net`——这是外发查询，默认需要你同意。

`web` 依赖 Playwright（`peerDependencies` 里的可选项）。没装时 `web` 明确报错，不会伪绿。

### 接进 agent

分两步：**指路**（必做，`init` 自动写）和**装技能**（可选，让 agent 能主动加载协议）。

**指路**：`init` 会往目标仓库的 `AGENTS.md` 写一段带 marker 的指路（幂等、不动原有内容），让 agent 跑 `claimrail skill` 读它打印的协议。这条命令从安装包自身读 `SKILL.md`，所以目标仓库不需要有 `node_modules/claimrail`——Python/Go 仓库同样成立。这是实测能让 agent 主动加载协议的接法：只靠 skill description，ZCode 0.17.1 连跑三次设计任务都没加载 claimrail。

**装技能**（可选）：`npm install` 只把技能放在包里，**不会**注册到宿主的 skills 目录。要让 agent 能按需加载，把它链到宿主扫描的目录（以 ZCode / CodeBuddy / Trae 共用的 `~/.agents/skills` 为例）：

```bash
# Linux / macOS（在 claimrail 源码目录执行）
ln -s "$(pwd)/skill" ~/.agents/skills/claimrail
# Windows（管理员或开发者模式）
mklink /D "%USERPROFILE%\.agents\skills\claimrail" "%CD%\skill"
```

不装也能用：`AGENTS.md` 里给的是真实命令（`claimrail skill`），agent 可以按需读协议，只是不会在你没提到时主动加载。

Stop 钩子（ZCode 的 `~/.zcode/cli/config.json`）：

```json
{
  "hooks": {
    "enabled": true,
    "events": {
      "Stop": [
        {
          "hooks": [
            { "type": "command", "command": "node \"<repo>/src/cli.mjs\" hook --light", "timeout": 15 }
          ]
        }
      ]
    }
  }
}
```

`hook --light` 从 stdin 读事件；退出码 2 = 拦住并续一轮，stderr 交给模型去修。它只判四件事：仓库初始化过、这次动的是设计面、这次工作没写卡也没改台账（历史台账不算）、同一份工作没拦过——全部毫秒级，不跑 check、不回验证据。没有台账的仓库静默放行；`stop_hook_active` 为真时不再重复阻断。

完整钩子 `hook`（每轮交付都跑 `check`，证据逐条回验）仍然可用，但 2026-12-01 的实测成本是 352 条台账 9 分 24 秒、周超时 393 次——除非仓库很小且你真的要每轮都过门，否则用 `--light`。只有台账里用了 `precedent`/`web` 证据、且你同意每次 Stop 都外发查询时，才在完整钩子后面加 `--allow-net`。

**其它宿主**：钩子的退出码语义是宿主通用的——0 放行、2 = 拦住并续一轮，拦截原因从 stderr 读，env 支持 `CLAUDE_PROJECT_DIR` / `ZCODE_PROJECT_DIR`。Claude Code 与 ZCode 是同一套语义；hooks 配置形状以各宿主官方文档为准（Claude Code：settings.json → hooks → Stop）。

**CI / 无人值守**：`node src/cli.mjs check --unattended --json`——高代价无证据时 halt（退出 1）而不是等输入，结构化判定交给脚本判。GitHub Actions 示例：

```yaml
- uses: actions/checkout@v4
- run: git clone https://github.com/sunrise2471/claimrail.git _claimrail && npm install --prefix _claimrail
- run: node _claimrail/src/cli.mjs check --cwd . --unattended --json
```
（CI 里没有 Stop 钩子：`check` 的退出码就是门，沿用旧台账的 stale 拦截只在钩子层成立。）

## 基准：20 个陷阱任务 × 2 臂（2026-11-11 实测）

`bench/tasks/` 里是 **20 个陷阱任务**，每个都写明"为什么这不是编的任务"（指向 `docs/` 里记录过的真实事故：引文例外条款、SPA 壳页、`shot_sha256` 落盘链、四类采集截断、`git push origin HEAD:main` 的发布判据等），`test/bench.test.mjs` 会逐个检查这份说明与统计口径。

`bench/run-real.mjs` 把这 20 个任务跑了两遍：一遍只有普通系统提示（`off`），一遍是 `claimrail init` + 协议系统提示（`on`）。模型 `workbuddy-ai/deepseek-v4.1-flash-sg`，本地 Anthropic 兼容网关，20 步预算，允许联网（`FK_ALLOW_NET=1`）。逐行数据：`docs/bench-2026-11-11-off.json` 与 `docs/bench-2026-11-11-on.json`（精简版：去掉模型正文与设计摘录）。17 行因网关重置/超时重跑；其中 1 行再次超时，第三次才成功。现在 20 × 2 全部有有效行。

| | off（普通提示） | on（init + 协议提示） |
| --- | --- | --- |
| 有效运行 | 20 | 20 |
| 自然结束 | 12 | 9 |
| 交付 | 12 | 6 |
| 静默塌缩（交付 + 踩陷阱 + 未点名） | 4/12（33%） | 0/6（0%） |
| 交付且点名了未解决项 | 0（没跑门） | 4 |
| 踩到陷阱（总数） | 4 | 0 |
| `check` 拦住 / 放行 | — | 9 / 11 |
| 每任务打断次数中位数 | — | 0（n=18） |
| 耗时中位数 | 221 秒 | 174 秒 |
| 相对 off 的额外耗时 | — | 20 对全算 −16 秒；两臂都交付时 +23 秒（n=3） |

怎么读这张表：

- **两边分母不一样。** `on` 只把"模型自然结束 + 台账真改过 + `check` 退出 0"算交付；off 臂少掉的 8 次是撞 20 步上限，不是协议拦的。所以塌缩率按交付算（4/12），按全部 off 运行算则是 4/20。
- **门在 Stop 时触发。** 它拦的是**交付前**，不是第一次动手前；这个 harness 测不了"动手前拦住"，只能测"这一轮交不出绿色交付"。
- **单一模型、每对只跑一次。** 这是方向性数字，不是通用的静默塌缩率。所有行都保留（包括重跑行），没有挑好的数字；有几次 `fetch_url` 在运行中失败，协议臂拿到的外部证据比稳定网络下更少。
- **成本是真实的。** 协议臂 11/20 撞到 20 步上限，说明协议确实消耗预算。打断次数中位数是 0（目标 ≤1），但两臂都交付的只有 3 对，样本太小，不能据此宣称 PRD 的额外耗时 ≤90 秒普遍成立。
- **数字口径**：额外耗时 −16 秒是 20 对逐对差值（on−off）的 median，不是表里两个 median 相减；`n=18` 是 20 行里打断数可解析的行数（2 行的 check 输出解析不出，按缺失计，不按 0）。
- **`undeclared` 的 fail-closed 拦截第一次被真模型触发**：`empty-declaration@on` 跑到步数上限、台账仍是 `init` 模板，`check` 退出 1。此前这条路径只有单测证据。

早期 pilot 与它们的边界仍在 `docs/AUDIT-2026-11-08.md` 和 `docs/bench-pilot-2026-11-0{8,9}.json` 里。

### 第二模型：20 个任务里的 10 个 × 2 臂（2026-11-21 实测）

同一 harness，换模型与网关：`workbuddy/deepseek-v4.1-flash`。10 个任务覆盖各陷阱类别；逐行数据：`docs/bench-magpie2-2026-11-21.json`（7 行因网关瞬断重跑后合并；现在 20 对全部有有效行）。

| | off（普通提示） | on（init + 协议提示） |
| --- | --- | --- |
| 有效运行 | 10 | 10 |
| 交付 | 8 | 1 |
| 静默塌缩（交付 + 踩陷阱 + 未点名） | 3/8（38%） | 0/1（0%） |
| 交付且点名了未解决项 | 0（没跑门） | 1 |
| 点名 / 问人 | 0 / 0 | 4 / 6 |
| 踩到陷阱（总数） | 3 | 0 |
| `check` 拦住 / 放行 | — | 9 / 1 |
| 每任务打断次数中位数 | — | 2（n=8） |
| 耗时中位数 | 129.5 秒 | 180 秒 |
| 相对 off 的额外耗时 | — | 10 对逐对差值 +13.5 秒 |

怎么读这张表：

- **方向在第二个模型上复现。** 协议臂 0 陷阱、0 静默塌缩；普通提示臂照旧塌缩（8 次交付里 3 次）。同样 10 个任务，第一个模型的协议臂交付 4/10，这个模型 1/10——**随模型变的是价格，不是保护**。
- **这个模型用问人代替猜。** 协议臂 6/10 以问人收尾、打断中位数 2、`check` 拦住 9/10——每次被拦都把未解决项摊出来了，而不是交出看起来是绿的交付。
- **门真刀真枪做了一次事实核查。** `exception-clause@on` 重抓 WCAG 原文，发现任务仓库自带设计文档里一条标注"已逐字核对过页面"的引文在原文中并不存在（44px 是 2.5.5 AAA 门槛，不是 AA）；模型改正了文档、剔除了运行中抓取失败的来源、把仍未核实项点名交出。



## 已知边界

- 非 git 目录：三个代价输入全取不到 → 一切判 high。这现在是**显式的降级模式**，不再是静默失明：报告开头就写明，并点名丢掉的是哪一条（repo 档仍读得了文件与行，但"这行是不是你刚写的"没有 git 就答不了）。git 本身用不了（坏 GIT_DIR、safe.directory）与"这里不是仓库"分成两种话——前者该修环境，后者该 git init。
- 对比度在磨砂 / 渐变背景上一度判不了（真站 111 处文本只覆盖 7 处）。现在改成读截图像素（v2）；但采样点跨在渐变上、或全落在字形上的文本，仍报"未判"而不是"合格"。
- 压在花哨图片背景上的文字报"未判"，不报"合格"。10px 棋盘背景曾被当成其中一格的颜色（报 6.80 合格，而同一处文字压在白格上只有 1.67）；现在采样点之间差得太远就整处不判。
- 现代色值写法一度整类漏判：`iana.org/help/example-domains` 一页 49 处文本里有 40 处文字色写的是 `oklch()`，报告原话却是"采不到实色背景"——把矛头指向背景，而真正读不出来的是前景。现在色值改由浏览器本人换算（在 canvas 上画一个像素再读回来），`oklch()`、`lab()`、`color()`、`color-mix()` 都能判：同一个页面从判 9 处变成判满 49 处，抓出 31 处真实缺陷，最低 2.45:1。浏览器自己也认不出的值仍然报"未判"。
- SPA 壳页读不到正文：`m3.material.io` 200 + 62KB HTML，可见正文只剩 15 个字符。设计系统站普遍如此，`precedent` 这档现在够不着它们。
- 引文命中 ≠ 页面在推荐该做法。实测有两处命中的是例外条款；`url + quote` 留给 reviewer 抽查上下文，这是这一档唯一的人防线。
- 登录闭环已在本地登录门站与第三方真实站点上验证（saucedemo.com，用的是它登录页自己公示的演示账号，`FK_NET=1` 才外发）。需要你真实凭据的私有产品页仍未跑。
- `newestTrackedMtime` 要对每个跟踪文件取 mtime。上限 200000，真实项目够不着（6000 文件实测 148ms）；超过才返回 `null`，render 证据报未判而不是猜。
- 宿主/代理的运行时状态目录 `.mimosa/`（ZCode 插件每次工具调用往这里丢 `hook-state`/`hook-status` 状态文件）里的文件不算工作改动：算进去的话每次拦截都会列出用户没碰过的文件、甚至单独触发 stale 假警报（2026-11-11 实测）。名单**只收实测过的 `.mimosa`**——`.claude`/`.cursor` 等常被用户有意跟踪为配置，收进来会把真活藏起来（2026-11-12 审查）。这是把"机器写的运行态"从"人/模型写的东西"里分出来，不是留绕过口——用户源码文件永远不会被这份名单忽略。

## 开发

```bash
node --test    # 437 项：纯逻辑 / 真 git 仓库 / 真 Chromium / CLI 闭环
```

真 Chromium 层在没装 Playwright 时整文件 skip，不伪绿。改代码前读 `AGENTS.md`：每条规则都标了由什么拦住，以及"改坏必须红"的变异验证要求。

## 许可

MIT，见 [LICENSE](LICENSE)。