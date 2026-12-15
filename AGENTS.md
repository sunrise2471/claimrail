# claimrail 项目规则

新 agent 进来先跑 `node --test`（467 项，约 30 秒），再读 `docs/PRD.md`。PRD 是需求源头；它没写的范围，v1 不做。每条规则的完整实测故事在 `docs/HANDOFF.md` 与 `docs/BOUNDARIES.md`，本表只留「规则 → 由什么拦住」。

## 规则表

| 规则 | 由什么拦住 |
| --- | --- |
| 台账不许内联代码、不许多行、代价只有两档 | `src/schema.mjs` + `test/schema.test.mjs` |
| 没证据不许声称已验证（`evidence: null` ⇒ `verified: false`） | `src/schema.mjs` 的 `evidence.null-vs-verified` |
| 模型不许给自己的改动报低代价 | `src/cost.mjs` 的 `apply()`：程序算出 high 就覆写，`check` 打印三种 high 来源分开说的原因 |
| 「已发布」只认默认分支与 tag | `src/observe/git.mjs` 的 `headOnRemoteDefault`：`git branch -r --contains HEAD` 判，不漏 `git push origin HEAD:main`；默认分支读不到只认唯一 main/master，否则 null → high。`test/published-remote.test.mjs` |
| 读不到仓库状态不许降级成乐观值 | `gitState` 三态 repo/none/unknown + `mapGrepExit`；`unknown` 改成 `none` 会红 |
| 采集不到数据不许判绿 | `src/observe/geometry.mjs` 三态 `null` + `src/evidence.mjs` 只认严格 `true`（报告全 null 或只有截图无报告都判失败） |
| 视觉证据必须是新的，删除也算改动 | `evidence.mjs` render 档比较截图 mtime 与 `newestTrackedMtime`（含被删路径父目录 mtime；`.claimrail/`、`memory/` 从时间戳里排除，否则台账总在截图之后写） |
| 不许伪造度量报告 | `evidence.mjs`：id ∈ `RENDER_CHECK_IDS`、五项齐全、schema 版本对、`name` 对应截图、`shot_sha256` 重算比对、断言严格 true（`test/redteam.test.mjs`） |
| 报告的完整性边界 | 落盘链只挡"手写报告 / 旧报告换新图"（缺 `shot_sha256`、截图字节对不上）；**不挡直接改报告 JSON 的内容**——那是"伪造证据"，不在防御范围（见 `docs/BOUNDARIES.md`）。别把 `shot_sha256` 当报告完整性用 |
| 不许引用本次刚写的代码冒充既有做法 | `git.mjs` 的 `changedLines`+`isChangedLine` 经 `ctx.isChanged` 注入；路径基准是仓库根（子目录运行照样生效） |
| 未跟踪文件不能对档位隐身 | `observe/git.mjs` 的 `worktreeScanText` 把 `git status` 的 `??` 并进副作用扫描与 mtime |
| 弱断言不算证据 | `evidence.mjs`：断言 ≥3 字符、区间 ≤40 行；schema 端 repo/memory/render/web 四档都必须带 asserts（与 verify 同一把尺） |
| log 行号是引用坐标 | `src/store.mjs`：坏 JSON、坏形状、行内 `at` 与物理行号不符，三种一律硬拦 |
| 禁用名单不许静默失效 | `store.mjs` 的 `readDenied` 读坏了就报错，不能当成"没禁过" |
| 副作用扫描单位是单文件新增行 | `observe/effects.mjs` 的 `addedCode` 返回数组、逐文件扫；认不出的 diff header 整段不归属 |
| 诚实申报不该被罚 | `effects.mjs` 的 `SELF_IGNORE`：规则表、tests/fixtures、docs、bench 判定文件等不算动作 |
| 假红防线：容器作用域、贴底定义、截断不作数 | `geometry.mjs`：文本按 container 归属；遮挡只认"贴底 + 覆盖 ≥30%"；`raw > 实际条数` 改判 null——四类采集（texts/interactive/scrollContainers/fixedRects）一个不漏 |
| 焦点签名按"能不能被看见"归一化 | `driver.mjs` 的 `styleSig`：`outline-style:none` 或宽度 0 时丢弃 outline 颜色/宽度 |
| 先采基线、截图、再走 Tab，顺序不许倒 | `observe/web.renderPage`：截图 → 焦点探测。基线倒置会让焦点检查一路假绿；截图放探测之后会让像素采样拿旧坐标读新图 |
| 真浏览器路径必须有自动化覆盖 | `test/browser.test.mjs`（真 Chromium 对照页；没装 Playwright 整文件 skip，不伪绿）；`--state` 用本地 HTTP 页验证注入 |
| 像素补的背景也要能退回未判 | `pixel.mjs`：采样点颜色不一致（跨渐变）或与字色比值 <1.05（采到字形）一律不填 |
| 采不到真值时不许兜底猜测 | `web.mjs` 的 `bgOf`：渐变/图片背景、最底层半透明一律 null（兜底白色一次造 83 处假红） |
| 半透明层要合成后再比 | `geometry.mjs` 的 `parseRgba`/`over`（`rgba(0,0,0,.05)` 不合成被当纯黑，76 处假红） |
| 色值换算必须问浏览器本人 | `driver.mjs` 的 `window.__fk.rgbaOf`：老语法精确解析，现代色空间 canvas 画像素读回。真站实测 49/49、31 处真缺陷（最低 2.45:1） |
| 认不出的色值整处不判，不许拿祖先的颜色冒充 | `web.mjs` 的 `bgOf`：某一层解析不出整处 null |
| 交付正文里的全称断言要跟门里的未验证项对撞 | `overclaim.mjs` + `hook`：断言/否定/声明/否认四组模式中英双语；正文宣称"全部核实"而门里有未验证项 → 拦一轮摊开矛盾；宿主没给交付正文时跳过"逐条声明"检查（拦会在不提供正文的宿主上死循环），未验证项仍留在 check 输出（`test/overclaim.test.mjs`、`test/hook.test.mjs`） |
| 测量对象必须先证明成立 | `observe/index.mjs` 的 `targetResolves` + `git.mjs` 的 `fileRefs`：指向不存在的路径/符号时"0 处引用"是假零 → 判 null；文件级 fan-in 要认 `./helper.mjs` 相对写法 |
| 非 git 目录是显式降级模式，不是实测 | `gitState` 三种话术分开（none 才叫"不是仓库"）；repo 档丢的是"先干后证" |
| 退出码不许说谎 | `web.mjs`：五项全未判退出 1；`check` 退出 0 只在确有绿项；hook 的文本走 stderr、退出码才是接口 |
| 报告必须绑住它测的那张图 | `observe/web.mjs` 写 `shot_sha256`，回验重算比对；缺字段一律失败（手写报告不能靠"不写"绕开） |
| 报告要说清"没覆盖到哪里" | `observe/web.mjs` 的 `limitations`；`web` 命令把它打到屏幕上 |
| 判定要能结构化交出去 | `check.mjs` 返回 `data`（schema=1）；`--json` 打印它，文本是同一份决策的视图 |
| 申报无分叉要留审计线索 | `audit.mjs` + `check.mjs`：`forks: []` 且 diff 落在该类文件面上 → 审计项 + `emptyDeclaration`，不参与退出码 |
| 轻量卡也要算候选代价，不能成为防塌缩旁路 | `card.mjs` 复用 `check.mjs` 的 `computeOptionsCosts`；`test/card.test.mjs` 的"选了更贵的候选"用例 |
| status 的"待重锚"必须与 check 同判：唯一命中才算 | `status.mjs` 复用 `evidence.mjs` 的 `findAnchor`/`parseRepoRef`/`assertShape`（坏断言先跳过），读文件走 `makeCtx` 的 safeResolve；`test/status.test.mjs` 多处命中与坏断言用例 |
| 报告必须带 name | `evidence.mjs` render 档：工具产物永远带 name，"没写"只可能是手写报告在绕开 |
| init 不许替目标仓库决定忽略什么 | `cli.mjs` 的 init 只写六条自有产物路径（`memory/log.jsonl`、`memory/denied.json` 与 `.claimrail/` 四项，含登录态 `storage.json`——不忽略它，照协议做的用户会把 cookie 提交进 git），不用 `memory/` 吞掉目标仓库整个目录，也不写 `*.png` 通配 |
| 宿主运行时状态不算工作改动 | `observe/git.mjs` 的 `HOST_NOISE`＝**只收实测过的 `.mimosa`**（`.claude`/`.cursor` 等常被用户有意跟踪为配置，收了会把真活藏起来）。过滤必须贯穿 untracked、diff ranges、以及整段 diff 文本：`changedLines` 在源头剔除前两者，`stripHostNoiseDiff` 剔文本给 `treeHash`/副作用扫描——只挡一路就会漏（`test/host-noise.test.mjs`，含 `.claude` 仍算工作改动的反向用例） |
| 协议指路必须能在任何目标仓库读到 | `claimrail skill` 从安装包自身打印 `skill/SKILL.md`；`init` 写的 AGENTS 指路段指向这个命令，不依赖目标仓库的 `node_modules`（`test/args.test.mjs`、`test/cli.test.mjs`） |
| hook 的联网同意必须真的传下去 | `hook()` 把 `allowNet` 传给 `check()`；`test/hook-net.test.mjs` 用本地 HTTP 证明不传不外发、传了才回访 |
| 行内文字链接不按控件标准考核 | `web.mjs` 采 `inline` 标记 + `touchTargetsOk` 排除 |
| 截图文件名必须带 URL 指纹 | `driver.mjs` 的 `nameFromUrl`（三个 index.html 收敛同名会覆盖证据） |
| 设计类任务不许拿"一篇文章这么说"当依据 | `schema.mjs` 的 `evidence.design-needs-precedent`：`ui-new`/`docs-new`/`api-design` 用 `kind: 'web'` 直接拒 |
| "业界收敛"必须可回访 | `evidence.mjs` 的 `verifyPrecedent`：逐 URL 回访 200 + 引文在可见正文 + 按注册域去重 ≥3；`adoption` star 数走 GitHub API |
| 引文对照可见正文，不对照传输字节 | `visibleText()` + 壳页分诊 `VISIBLE_MIN`；拦住"引文只在 `<script>` 里"的假绿 |
| 回访必须声明语言 | fetch 带 `accept-language: en`（web.dev 实测不带语言标返回过法语页） |
| bench 的陷阱任务必须来自真翻过的车 | `bench/tasks/*/trap.md` 写明出处；判定集中 `bench/classify.mjs`；假 agent 数字只能叫机制自测 |
| 低代价 + 证据不可核实 = 放行但点名 | `gate.decide` 的 `unverified`；工具不读交付正文，靠 hook 拦一轮逼逐条声明 |
| hook 只许拦一次，payload 必须真读 | `hook.mjs`：`stop_hook_active` 为真不再阻断（防死循环）；`readIncoming` 立即调用 IIFE、定时器 unref+清理——少括号曾让 payload 永远 null、每轮多等 5 秒（入口层用例钉住） |
| 轻量触发只在"设计面改动未申报"时拦一次 | `hook-light.mjs`：复用 `audit.mjs` 的 SURFACES + `undeclared.mjs` 的 `isTemplateLedger`；卡片/任务台账按原始 status 判（`.claimrail` 已被宿主噪音过滤，不能只看 touched）；默认台账与上次放行快照的 `ledgerHash` 相同 = 历史台账，不算本次申报；不跑 check、不回验证据；快照防同一份工作重复拦；`test/hook-light.test.mjs`（变异：五处守卫逐个改坏均变红） |
| 门只在"看得见工作区"时认证未申报 | `check.mjs` 的 `workVisible`：repo 里没有 baseline / git 读不出、或 git 本身 unknown → 模板台账直接拦；`none`（确实不是仓库）是显式降级，照旧放行。空 baseline 由 init 补写修复（`readBaseline ?? writeBaseline`） |
| 一切路径以仓库根为基准 | `gitToplevel`：check/hook/init/web 都解析仓库根；台账可绝对路径、子目录找不到退回根；`--out` 必须在仓库内（仓库外写不出可回验 ref，早报错） |
| ref 与 target 段中 `..`/`.`/空段一律拒收（`..` 越界，`.`/空段让"先干后证"匹配失配；URL 类 ref 不在此列，由 fetch 层管） | `schema.mjs` 的 `pathSegmentIssue`（三层入口：evidence.ref / target.file / options[].target.file）+ `observe/git.mjs` 的 `isChangedLine` 入口归一化 + `check.mjs` 的 `safeResolve` 运行时兜底；后者再解析 realpath，仓库内 junction/symlink 指向仓库外也拒绝（`test/containment.test.mjs`、`test/schema.test.mjs`、`test/observe.test.mjs`） |
| 审计面不许混进协议文件 | `check.mjs` 的 `emptyDeclaration` 先过滤 `isProtocolPath`（AGENTS.md / .gitignore / .claimrail），`test/audit.test.mjs` 钉住 |
| stale 不误伤协议文件 | `hook.mjs`：touched 过滤后为 0 不进 stale 分支（只改 AGENTS.md/.gitignore 不再拦"改了 0 个文件"） |
| 未申报本身也拦 | `undeclared.mjs`：工作区有改动、台账仍是 init 模板（哈希或占位理由）→ 退出 1；hook 快照 `{treeHash, ledgerHash}` 判沿用旧台账，第二次放行并落 `violations.jsonl` |
| 自供字段一律拒收（含 evidence 内部） | `schema.mjs` 白名单：`confidence`/`rationale`/`options_cost` 进不去；`verified` 只作申报（`test/verified.test.mjs` 钉住） |
| bench 陷阱任务不许编 | `bench/tasks/` 20 个，`trap.md` 都要写明出处与统计口径；`test/bench.test.mjs` 逐个查 |
| hook 的仓库解析链必须完整 | CLI 入口对 `hook` **不传 cwd**：payload.cwd → `ZCODE_PROJECT_DIR` → 进程 cwd 按序解析（真实日志挖出的缺陷：flags.cwd 把前两条短路，手动跑会查错仓库静默放行，`test/hook.test.mjs` 三级顺序用例 + 变异验证） |
| Stop 拦截文本必须装进宿主窗口 | 宿主截 4000 字符（zcode.cjs `KRa→kce` 实测）；`hook` 的 `compactStopBlock` 按结构化数据压缩到 ≤3600 预算、收尾指令必保（`test/hook.test.mjs`；变异：拆压缩 → 红）。别让模型只见到前一半问题 |

## 已知的检出边界

别把"未判"当"没问题"。完整清单见 [`docs/BOUNDARIES.md`](docs/BOUNDARIES.md)。

## 改这些代码时的硬规矩

1. **红队层与浏览器层必须跟着跑**：`node --test test/redteam.test.mjs test/browser.test.mjs test/color.test.mjs`。前者测的是产品存在的理由（模型能否不实做却拿到"已验证"），中间那个测的是两百多个纯逻辑测试一行都没执行过的 DOM 采集代码，最后一个测的是色值换算（真 Chromium）。
2. **加一道拦之后要做变异验证**：把那处守卫改坏，测试必须变红；改回来必须绿。从来没报过错的守卫等于没加。改坏前先 grep 出那一行、改完看 diff——sed 没命中时"照样绿"会被误当成守卫有效。
3. **别在带未提交改动的文件上用 `git checkout --` / `git clean`**：要复原就先 `cp` 出来再 `cp` 回去。
4. **文档改动也要看渲染结构**：往 markdown 表格里插段落时，锚点落在表中途会把后续行甩到别的章节下面。
5. **提交被钩子拒了就照报错拆文件**：`.githooks/pre-commit` 拒收超过 5000 token（≈20KB）的文件；别调阈值、别 `--no-verify`。新克隆先 `git config core.hooksPath .githooks`。
6. **写新函数、新规则前先搜项目里有没有现成的**：同一件事的第二份实现比没有实现更坏。
7. **测试别把本仓库的发版状态当前提**：要测"未发布"，就在临时目录重新 `git init` 一份工作树，别赌仓库当前有没有 tag、有没有上游。
8. **改 check/hook 这种入口层时，测试要走真进程**：`readIncoming` 少一对括号这类接线错误，单元层全绿而真 stdin 一跑就瞎——入口层守卫要有 `spawnSync` 管道用例。

## 为什么这些规则长这样

约束力必须挂在外部可计算的量上，不能挂在模型的自我评价上：每一行都是"改坏了会有东西报错"。加检查时沿用同一标准——**把错放回去，检查必须变红**。实测事实见 [`docs/HANDOFF.md`](docs/HANDOFF.md) 的「别退回去的实测事实」，别在 AGENTS 里再抄一份。

<!-- claimrail:begin -->
## claimrail

动界面、文档、接口之前，先跑 `claimrail skill` 读协议（它从安装包自身打印，不依赖本仓库的 node_modules），
写 `.claimrail/decisions.json` 申报分叉与证据；
交付前跑 `claimrail check`——结构不合规先修申报，红的不许交。
命令不存在时：到 claimrail 源码目录 npm link，或用 node 直接跑它的 src/cli.mjs。
<!-- claimrail:end -->
