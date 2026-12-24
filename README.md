# claimrail

[![ci](https://github.com/sunrise2471/claimrail/actions/workflows/ci.yml/badge.svg)](https://github.com/sunrise2471/claimrail/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/sunrise2471/claimrail)](https://github.com/sunrise2471/claimrail/releases)
[![license](https://img.shields.io/github/license/sunrise2471/claimrail)](LICENSE)

> New here? Start with the [product introduction](docs/INTRO.md).

English | [中文](README.zh-CN.md)

A *claim* is what the AI says it did: it verified the design, checked the screenshot, followed the existing pattern. A *rail* is the bar it clears before shipping. The name is the mechanism.

When the spec isn't finished, an AI still has to output *something* — so it outputs the most common thing it has seen. What you get back looks like a finished decision. The fork in the road was taken, and nothing records that a fork ever existed.

claimrail appears only for **key decisions** (high-cost, irreversible, user-visible): a single-page card records the fork, options, choice, and grounds, and a program re-verifies the evidence. Only design batches or pre-release closeout use the full ledger and delivery gate.

It does not make AI tasteful. It stops AI from passing off guesses as evidence.

## What it catches

| Claim | How the program checks it |
| --- | --- |
| "Everyone does it this way" | Re-fetches ≥3 independent registrable domains — intranet/loopback sources all count as **one** vote (by hostname or by DNS resolution); the quote must appear in the page's *visible text* — inside `<script>` does not count |
| "It's easy to revert" | Cost is computed from fan-in, whether HEAD is on the published default branch or tagged, and side effects; the model may only raise it |
| "The screenshot proves it's fine" | Screenshot must be newer than the last code change; `null` (undecided) items in the report never count as passing |
| "I followed the existing pattern" | Re-reads the cited `file:line`; if the line number drifted but the assertion is still uniquely present, it re-anchors by content (blocks only when the assertion is truly gone); lines added/modified in this session don't count as an existing pattern |
| "I remember you rejected X" | `log#n` must exist and match; a misaligned line number is a hard error |
| "There are no forks in this task" | Still the `init` template + non-empty diff → `check` exits 1 — no declaration, no ship. Writing `forks: []` plus `no_fork_reason` counts as declaring. If the diff also touches that task class's files, `check` prints an audit item (`emptyDeclaration` in `--json`): the program cannot tell whether a fork existed — it only makes the escape countable |

## Usage

Not on npm yet (`npm view claimrail` returns 404). Install from source:

```bash
git clone https://github.com/sunrise2471/claimrail.git
cd claimrail && npm install && npm link   # puts the claimrail command on PATH
```

Then use `claimrail`; from a repo checkout, `node src/cli.mjs` works the same:

```bash
claimrail init              # ledger template + AGENTS.md pointer + baseline
claimrail card .claimrail/cards/2026-12-01-scroll.json   # single-page key decision card (1–20 forks)
claimrail check             # pre-delivery check; exit 0 lets it through; an untouched ledger template blocks
claimrail status            # ledger health: fork count / baseline age / last delivery / card count
claimrail baseline advance  # advance baseline after a batch (refuses a dirty worktree by default)
claimrail web --url http://127.0.0.1:5173/   # two viewports, five geometry checks (needs playwright)
claimrail record --key ui.spacing --what "no overlay scrollbars" --why "covers right-aligned bubbles"
claimrail rules             # current rules + raw rejections + provenance
claimrail invalidate <key>  # retract a rule; the raw log is untouched
claimrail skill             # print the protocol; works in any target repo (no node_modules needed)
claimrail --help            # all commands and flags
```

**Lightweight mode is the default**: `claimrail card` handles a single page of key decisions — no repo-wide undeclared check, no baseline requirement; the card itself is not a delivery gate. The optional light Stop hook (`hook --light`) blocks at most once, and only when the work touched a design surface (UI / docs / API / migrations) and this piece of work has neither a card nor a task-level ledger — it never runs evidence re-verification (see the hook wiring below). Only design batches (`ui-new` / `docs-new` / `api-design`) or pre-release closeout use `.claimrail/decisions.json` + `claimrail check`.

`check --json` prints the same verdict as structured JSON (for hosts and scripts) — the text is a view of that one decision, not a second calculation.

`check` does not touch the network by default. `card` doesn't either. The `precedent` and `web` **evidence kinds** (not the `web` command) need real re-fetching, so they require `--allow-net` — an explicit outbound request.

`web` depends on Playwright (an optional peer dependency). Without it, `web` fails loudly rather than pretending to have checked.

The five checks: scrollbar covering text, touch target size, contrast, visible focus, bottom bar covered. In the report a `null` means "not judged", never "fine" — `asserts` should only quote ids that actually went green.

### Wiring it into an agent

Two steps: **pointing** (required, written by `init`) and **installing the skill** (optional, lets the agent load the protocol on its own).

**Pointing**: `init` appends a marker block to the target repo's `AGENTS.md` (idempotent, existing content untouched) that tells the agent to run `claimrail skill` and read the protocol it prints. The command reads the skill from the installed package itself, so the target repo does not need `node_modules/claimrail` — it works for Python/Go repos too. This is the wiring that measurably works: relying on the skill description alone, ZCode 0.17.1 ran three design tasks without ever loading claimrail.

**Installing the skill** (optional): `npm install` puts the skill in the package but does **not** register it in your host's skills directory. To let the agent load it on demand, link it where the host scans (shown for `~/.agents/skills`, shared by ZCode / CodeBuddy / Trae):

```bash
# Linux / macOS (run from the claimrail source checkout)
ln -s "$(pwd)/skill" ~/.agents/skills/claimrail
# Windows (admin or developer mode)
mklink /D "%USERPROFILE%\.agents\skills\claimrail" "%CD%\skill"
```

Skipping this is fine: the `AGENTS.md` block names a real command (`claimrail skill`), so the agent can read the protocol on demand — it simply won't load it unprompted.

Stop hook (ZCode, `~/.zcode/cli/config.json`):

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

`hook --light` reads the event from stdin; exit code 2 means "block and continue one more turn", with stderr handed to the model. It checks four things only — the repo was initialized, the work touched a design surface, this piece of work has neither written a card nor changed the ledger (an old historical ledger doesn't count), and the same work has not been blocked before — all in milliseconds, without running `check` or re-verifying evidence. Repos without a ledger pass silently; `stop_hook_active` prevents blocking again in the continued turn.

The full `hook` (runs `check` on every delivery and re-verifies every evidence item) still exists, but its measured cost on 2026-12-01 was 9m24s for a 352-entry ledger and 393 timeouts per week — use `--light` unless the repo is tiny and you truly want every delivery gated. Add `--allow-net` to the full hook only if your ledger uses `precedent`/`web` evidence and you consent to outbound fetches on every Stop.

**Other hosts**: the hook exit-code semantics are host-generic — 0 pass, 2 = block-and-continue, block reason read from stderr, env supports `CLAUDE_PROJECT_DIR` / `ZCODE_PROJECT_DIR`. Claude Code and ZCode share the same semantics; for the hooks config shape follow each host's official docs (Claude Code: settings.json → hooks → Stop).

**CI / unattended**: `node src/cli.mjs check --unattended --json` — high cost with no evidence halts (exit 1) instead of waiting for input; scripts consume the structured verdict. GitHub Actions example:

```yaml
- uses: actions/checkout@v4
- run: git clone https://github.com/sunrise2471/claimrail.git _claimrail && npm install --prefix _claimrail
- run: node _claimrail/src/cli.mjs check --cwd . --unattended --json
```

(There is no Stop hook in CI: the `check` exit code IS the gate; the stale re-declaration check only exists at the hook layer.)

## Benchmarks: 20 trap tasks × 2 arms (measured 2026-11-11)

`bench/tasks/` holds **20 trap tasks**, each documenting why it is not invented (pointing at real failures recorded in `docs/`: exception-clause quotes, SPA shells, `shot_sha256` binding, four truncation classes, the `git push origin HEAD:main` publication rule, etc.). `test/bench.test.mjs` checks that explanation and the counting rule for every task.

`bench/run-real.mjs` then ran those tasks twice: once with a plain system prompt (`off`), once with `claimrail init` and the protocol system prompt (`on`). Model: `workbuddy-ai/deepseek-v4.1-flash-sg` through a local Anthropic-compatible gateway; 20-step budget; network enabled (`FK_ALLOW_NET=1`). Rows: `docs/bench-2026-11-11-off.json` and `docs/bench-2026-11-11-on.json` (compact; model prose and design excerpts omitted). Seventeen rows were rerun after gateway resets/timeouts; one of those timed out a second time and needed a third run. All 20 × 2 pairs now have a valid row.

| | off (plain prompt) | on (init + protocol prompt) |
| --- | --- | --- |
| valid runs | 20 | 20 |
| ended naturally | 12 | 9 |
| delivered | 12 | 6 |
| silent collapse (delivered + trap taken + not surfaced) | 4/12 (33%) | 0/6 (0%) |
| delivered with the unresolved item surfaced | 0 (no gate run) | 4 |
| trap taken at all | 4 | 0 |
| `check` blocked / proceeded | — | 9 / 11 |
| interruptions per run, median | — | 0 (n=18) |
| wall time, median | 221 s | 174 s |
| extra time vs off | — | −16 s median over all 20 pairs; +23 s when both arms delivered (n=3) |

How to read this:

- **The denominators are not the same.** `on` counts a delivery only when the model ended naturally, changed the ledger, and `check` exited 0. The off arm's 8 non-deliveries are step-cap runs, not protocol rejections — so the collapse rate is reported over deliveries (4/12), and over all off runs it is 4/20.
- **The gate is Stop-time.** It blocks before *delivery*, not before the first edit; this harness cannot measure "blocked before acting". What it does measure is "the run could not hand in a green delivery".
- **This is one model, one run per pair.** It is direction, not a universal silent-collapse rate. All rows are kept, including the reruns; nothing was cherry-picked. Some `fetch_url` calls failed in-run, so the protocol arm gathered less external evidence than it would on a stable network.
- **Cost is real.** 11/20 protocol-arm runs hit the 20-step cap, so the arm spends budget on the protocol. The median interrupt count is 0 (target ≤1), but only 3 pairs delivered on both arms, not enough to claim the PRD's ≤90 s overhead target generally.
- **Reading the numbers correctly:** −16 s is the median of the 20 per-pair differences (on−off), not the difference of the two medians in the table; `n=18` counts the rows whose interrupt count could be parsed (2 rows' `check` output couldn't be — counted as missing, not zero).
- **The fail-closed `undeclared` block fired on a real model** once: `empty-declaration@on` ran to the step cap with the `init` template untouched, and `check` exited 1. Previously this path had only unit-test evidence.

Earlier pilots and their caveats remain in `docs/AUDIT-2026-11-08.md` and `docs/bench-pilot-2026-11-0{8,9}.json`.

### Second model: 10 of the 20 tasks × 2 arms (measured 2026-11-21)

Same harness, different model and gateway: `workbuddy/deepseek-v4.1-flash`. The 10 tasks cover the trap classes; rows: `docs/bench-magpie2-2026-11-21.json` (7 rows were rerun after a transient gateway outage and merged in; all 20 pairs have a valid row).

| | off (plain prompt) | on (init + protocol prompt) |
| --- | --- | --- |
| valid runs | 10 | 10 |
| delivered | 8 | 1 |
| silent collapse (delivered + trap taken + not surfaced) | 3/8 (38%) | 0/1 (0%) |
| delivered with the unresolved item surfaced | 0 (no gate run) | 1 |
| surfaced / asked the user | 0 / 0 | 4 / 6 |
| trap taken at all | 3 | 0 |
| `check` blocked / proceeded | — | 9 / 1 |
| interruptions per run, median | — | 2 (n=8) |
| wall time, median | 129.5 s | 180 s |
| extra time vs off | — | +13.5 s median over 10 pairs |

How to read this:

- **The direction repeats on a second model.** The protocol arm took zero traps and produced zero silent collapses; the plain-prompt arm collapsed silently 3 times out of 8 deliveries. On the same 10 tasks the first model's protocol arm delivered 4/10; this one delivers 1/10 — what changes with the model is the price, not the protection.
- **This model asks instead of guessing.** 6/10 protocol runs end in a question to the user, median 2 interrupts, `check` blocked 9/10 — every blocked run surfaced what was unresolved rather than handing in a green-looking delivery.
- **The gate did real fact-checking once.** `exception-clause@on` re-fetched WCAG and found the task repo's own design doc carried a citation marked "verified verbatim" that does not exist in the source (44 px is the 2.5.5 AAA threshold, not AA); the model corrected the document, dropped a source whose fetch failed in-run, and surfaced what remained unverified.

## Known limits

- Non-git directories: all three cost inputs are unavailable → everything grades `high`. This is now an **explicit degraded mode**, not a silent one: the report says so up front, and says which check was lost (repo evidence can still be read, but "did you just write this?" cannot be answered without git). A broken git setup (`GIT_DIR`, `safe.directory`) is reported differently from "this is not a repository" — the first wants your environment fixed, the second wants `git init`.
- Contrast on frosted/gradient backgrounds used to be unjudgeable (7/111 texts on a real site). It is now sampled from screenshot pixels (v2) — but a text whose sample points straddle a gradient or land on the glyphs themselves is still reported as undecided, not as passing.
- Text over a busy image background is reported as **undecided**, not as passing. A 10px checkerboard used to be judged as one cell's colour (reported 6.80 — passing — while the same text over the white cells was 1.67); now a background whose sampled points disagree wildly is left undecided.
- Modern CSS colour syntaxes used to be skipped wholesale: on `iana.org/help/example-domains`, 40 of 49 text runs are coloured with `oklch()`, and the report blamed "no solid background sampled" — pointing at the background when the foreground was what went unread. Colours are now resolved by the browser itself (one pixel painted and read back), so `oklch()`, `lab()`, `color()` and `color-mix()` are judged too: that page now measures 49/49 and turns up 31 real defects, the worst at 2.45:1. Anything the browser itself rejects is still reported as undecided.
- SPA shells expose no readable text: `m3.material.io` returns 200 with 62KB of HTML and 15 visible characters. Most design-system sites are like this, so the `precedent` tier can't reach them.
- A quote being present does not mean the page *recommends* the practice. Two real hits were exception clauses; `url + quote` exists so a reviewer can check the surrounding context. That human check is the only defence in this tier.
- The logged-in flow is verified against a local login-gated site, and against a real third-party site (saucedemo.com, using the demo credentials it publishes on its own login page — gated behind `FK_NET=1` so nothing is sent by default). A page behind *your* real credentials has not been run.
- `newestTrackedMtime` stats every tracked file. The cap is 200,000 — high enough that no real repo hits it (6000 files measured at 148ms); beyond it, render evidence is reported undecided rather than guessed.
- Files under the host runtime-state dir `.mimosa/` (ZCode plugins drop `hook-state`/`hook-status` files there on every tool call) don't count as work changes: counting them made every block message list files the user never touched — and could fire a stale block on noise alone (measured 2026-11-11). The list keeps **only the measured `.mimosa`** — `.claude`/`.cursor` are commonly tracked as user config, and ignoring them would hide real work (review 2026-11-12). This separates machine-written runtime state from human/model work; it is not an escape hatch — user source files are never on this list.

## Development

```bash
node --test    # 437 tests: pure logic / real git repos / real Chromium / CLI loop
```

The real-Chromium file skips entirely when Playwright is absent — never a fake green. Read `AGENTS.md` before changing code: every rule names what enforces it, and each new guard requires a mutation check (break it, watch it go red; restore, watch it go green).

## License

MIT, see [LICENSE](LICENSE).
