---
name: claimrail
description: 只在关键决策（高代价、不可逆、用户可见）上留下轻量决策记录；用 claimrail card 生成单页卡片，程序回验证据。日常重构、bugfix、测试不加载。用户说"这不是我要的""按我们的惯例来"或 claimrail check 报 block 时也用。只有三类不用：改错别字、纯重命名、已知成因的 bug。 Leave a lightweight decision card for high-cost, irreversible, or user-visible decisions; a program re-verifies evidence. Skip routine refactors, bugfixes, and tests. Use it when the user says "not what I wanted"/"follow our conventions", or when claimrail check blocks. Only three exceptions: typo, pure rename, bug with a known cause.
---

# claimrail：让选择留下痕迹

> 默认不加载、不写台账。只有**关键决策**（高代价、不可逆、用户可见）才开一张单页卡；日常重构、bugfix、测试不进入协议。完整台账只用于设计批次或发布前收口。

你在规格没写到的地方必须输出点什么，于是你会输出你见过最多的那个做法。这不是品味问题，是分布问题。这个技能把那一歩变成**看得见的决定**：先申报分叉，程序算改回来的代价，证据必须能被回访，红的不许交。

## 零、轻量模式（默认）

关键决策用单页卡，不用仓库级 `decisions.json`：

- 卡片放在 `.claimrail/cards/<日期>-<slug>.json`，只放 **1–3 个**关键分叉（最多 20 条）；
- 生成/检查：`claimrail card <卡片.json>`；本地证据自动回验，`precedent`/`web` 需显式 `--allow-net`；
- 卡片不是交付门：`✓ 可以继续` 就继续，`✗ 有待你定的关键决策` 就一次问完；宿主若装了轻量 Stop 钩子（`claimrail hook --light`），它只在 UI/文档/接口文件有改动、且这次工作没写卡也没改台账时拦一次，不跑证据回验；
- 只有设计批次（`ui-new` / `docs-new` / `api-design`）或发布前收口，才用完整 `claimrail check` 的任务级台账。

## 一、这次任务要不要走协议

按任务类型和代价判，别按"我觉得这次很简单"判：

- 走完整协议：`ui-new` `docs-new` `api-design` 的设计批次；
- 走轻量卡片：高代价、不可逆、用户可见的关键决策（不限于设计批次）；
- 不走：普通 `refactor`、test-only、`typo`、`rename`、`bugfix-known-cause`。若仓库仍要求申报，写 `"forks": []` 并给一句 `no_fork_reason`。

申报无分叉不禁止，但每次都会落盘。一个类别从来不长分叉，就是在这里逃逸。

若本次 diff 落在该类的面上（UI / 文档 / 接口文件），`check` 还会把这条审计项打印出来。它不拦交付——但**台账一字未动、工作区却有改动时，`check` 会退出 1**；写一句 `forks: [] + no_fork_reason` 才算申报。审计项不是噪音，是 review 时最先看的地方。

## 二、写台账

`.claimrail/decisions.json`：

```jsonc
{
  "schema": 1,
  "task_class": "ui-new",
  "forks": [
    {
      "fork": "聊天滚动区：覆盖式滚动条还是留 gutter",
      "options": ["覆盖式", "留 gutter"],
      "picked": "留 gutter",
      "evidence": { "kind": "repo", "ref": "src/Chat.tsx:88", "asserts": ["scrollbar-gutter"] },
      "target": { "file": "src/Chat.tsx", "symbol": "MessageList" },
      "cost_if_wrong": "low",
      "verified": true
    }
  ]
}
```

规则，不是建议：

- `options` 至少两项。只写得出一种，说明你还没找到分叉，不是这里没有分叉。
- **设计类分叉（`ui-new` / `docs-new` / `api-design`）默认按候选配 target**：候选写成 `{ "label": "覆盖式", "target": { "file": "src/Chat.tsx" } }`。"无证据却选了更贵做法就拦"这条规则（防塌缩到"见得最多的那个"）**只对配了 target 的分叉起作用**——不配 = 主动放弃这道防塌缩检查；真配不了就在交付说明里写明原因，别默默不配。
- 每个字段一行，不许内联代码。台账要进 git 给人 review。
- `cost_if_wrong` 你只能往高报。程序会算，你报低了会被覆写并打印出来——那次覆写就是你要重新想一遍的地方。
- `evidence: null` 时 `verified` 必须是 `false`。"我还没来得及查"是合法状态，"我没查但我说查了"不是。
- `verified` 只是写给人和 reviewer 看的申报，`check` 不采信它——证据照样逐条回验。别把它当免检开关。
- 不确定的分叉要写出来，哪怕你打算照默认做。**没申报的分叉是这套机制唯一抓不到的东西。**

## 三、证据分五档

本地三档优先（便宜、离线、权威），先说清它们长什么样：

- **repo**（仓库既有做法）——`{ "kind": "repo", "ref": "src/Chat.tsx:88", "asserts": ["scrollbar-gutter"] }`。行号过期、但断言内容在文件里唯一存在时，程序按内容重锚并放行（你不用为"别人在上面插了几行"反复改 ref）；断言真找不到、或命中多处无法确定，才拦。
- **memory**（本仓库的历史否决）——`{ "kind": "memory", "ref": "log#16", "asserts": ["覆盖式滚动条"] }`；ref 只认 `log#n`，asserts 是 ≥3 字符、对得上那条 log 内容的要点。`claimrail record` 写的就是这个文件。
- **render**（真浏览器报告）——`{ "kind": "render", "ref": ".claimrail/shots/名字.png", "asserts": [五项检查里判绿的 id] }`；**照 `claimrail web` 输出末尾给的一行抄，不要手写**——报告里没判的项写成判了，是最不能出现的伪造。

然后：

- **precedent（业界收敛）**——**设计类任务在 `repo` 与 `memory` 都拿不到依据时，必须走这一档，不许直接采用"最常见做法"**。理由：`repo` 回答的是"这个库怎么一致"，回答不了"业界公认的好做法是什么"；绿色项目没有前者，而只对齐仓库既有水平会把产出永久钉在平均值上。这一档就是用来对抗"AI 交出自己见得最多的那个"的。

  ```jsonc
  "evidence": {
    "kind": "precedent",
    "sources": [
      { "url": "https://alpha.dev/guide", "quote": "推荐用 8pt 栅格控制列表项纵向间距" },
      { "url": "https://beta.design/guide", "quote": "…" },
      { "url": "https://gamma.io/guide",  "quote": "…" }
    ],
    "adoption": { "repo": "primer/css", "minStars": 5000 }   // 可选，star 数由 GitHub API 实测
  }
  ```

  程序怎么查它：**逐个回访，引文必须真在那一页上**；按注册域去重后 **≥3 个独立域名**（转载同一篇不算两票）；`adoption` 的数字从 API 读，不接受任何转述。所以"某产品好评率很高"这种没量纲的话在这里说不出口——这正是它以前说不出口的原因。

- **web**：单一来源的补充说明。`ui-new` / `docs-new` / `api-design` 这三类**用它会被 schema 直接拒**，因为设计决策不能靠一篇文章。

够了就停：`repo → memory → render → precedent → web`。前四档能定案就不要往下走，`web` 之外都无依据时，答案是"去问人"，不是"照默认的来"。

**钩子场景（Stop 钩子默认不联网）**：`precedent` / `web` 两档在钩子里回验不了（"未获同意"）→ 会被当成"没证据"。所以：设计类分叉**优先用本地三档**（repo/memory/render）取证；确实只有 precedent 可用时，在交付说明里写明"这条待用户跑 `claimrail check --allow-net` 核实"，别在钩子语境里硬写 precedent 然后反复被拦。

## 四、交付前必须过门

```
claimrail check            # 本仓库内开发时用：node src/cli.mjs check
```

- `✓ 可以交付`（退出码 0）：继续。
- `✗ 交付被拦住（block）`：它列出的分叉**先问用户再动手**，一次问完，不要拆成三轮。问题就是台账里那些 `evidence: null` 的条目。
- `check` 最多运行两次；第二次仍被拦，就停下来把要用户定的事一次问完，不要继续硬试。
- `✗ 交付被拦住（halt）`：无人值守且高代价没证据。停下报告卡在哪，不要"先按常见做法建起来回头再说"。
- 台账结构不合规：先修申报，后面什么都不用跑。

## 五、前端改动

```
claimrail web --url http://localhost:5173/chat --state .claimrail/storage.json
```

多视口是默认的（390×700 和 1280×800）——覆盖式滚动条压字这类缺陷只在窄屏出现，只跑宽屏等于放过。

五项检查是：**滚动条压字**（scrollbar-clears-text）、**触摸目标**（touch-targets-ok）、**对比度**（contrast-ok）、**焦点可见**（focus-visible-ok）、**底栏遮挡**（bottom-not-covered）。报告里 `null` 是"没判"，不是"合格"；asserts 只抄判绿的 id。

页面起不来或需要登录又没登录态：**不许静默跳过**。在交付说明里写明"这一条我没能视觉验证，原因是 X"，并跑能跑的部分。

输出末尾会给一行可直接粘贴的 `evidence`，`asserts` 里只有程序判绿的项。照抄它，不要自己列——把 `null`（未判）写成"已验证"是这套机制最不能出现的事。

## 六、被用户否决之后

```
claimrail record --key card-gap --what "卡片上下间距至少 16px" --why "贴太紧"
```

同一条命中两次才升格成规则；`claimrail invalidate <key>` 废掉一条规则，但原始 log 不动（log 是真相，规则是缓存）。

记录前先跑 `claimrail rules` 查既有 key：同一类否决**复用同一个 key**（比如每次导航栏高度问题都用 `nav-height`），不要给每次事件起一个新名字。升格数的是"同 key 命中次数"——key 写成一次性事件名，同一条偏好就永远攒不到两次（本仓库 47 条真实否决 key 零重复，升格机制从未触发，2026-11-21 复盘）。

用户说"不是这个"的时候，你要记的是**要什么**（`--what`），不是他那句抱怨的原话。下次动手前先 `claimrail rules`。

`--anchor` 记的是**参照物**：用户点名"照这个做"的正例（"按我们仓库的惯例来"）。它不参与升格，不会变成规则——它的用途是下次同类分叉时点名"照 log#n 那个参照物做"，并在 `claimrail rules` 里单独一列。

## 不许做

- 不许为了过门把 `evidence` 填成看起来能回验但实际没跑过的东西——五种 kind 全部会被程序回访。`precedent` 尤其查得狠：域名会去重，引文会逐条比对原文。
- 不许把 `forks: []` 当默认答案。
- 不许在 block 时改台账措辞绕过提问，要改的是"去拿证据"或"去问人"。

---

---

英文协议（English protocol）：跑 `claimrail skill --en`——同一安装包打印，不用找文件路径。英文会话直接跑它，别硬读中文。
