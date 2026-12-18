# cheapGPT 1.11.1

**cheapGPT** is a project-local workflow for coding agents that spends strong models only where they change the result. A mid-tier **root** (the session you run) coordinates and verifies but never implements. Inexpensive **builders** write the code. A strong **planner** is called only when a choice is consequential. A fresh cheap **reviewer** judges whatever an assertion cannot settle. A small engine (`.cheapgpt/cheapgpt.mjs`) records every step and checks the order of steps.

A bounded change with exact proof takes the **DIRECT** route: the root writes the brief and no planner is called. Work with consequential uncertainty takes the **PLAN** route: the planner settles the shared decisions and divides the work. Both routes build, verify and ask you to accept. Compare the total cost per accepted result, including retries and review. Savings have not yet been measured.

cheapGPT has three standalone **editions**: Codex, Claude Code, and **Fusion** (formerly `exp`), with a Claude Code root and Codex CLI builders. Each edition has two **profiles** (`cheap`, `cheap-100`) that set the models. cheapGPT can also run inside [Bridgecode](#with-bridgecode) as an extension, and its builder rows can serve [cLoop](#cheapgpt-and-cloop).

## How it works

<!-- flow:start (generated from flow.json by tools/flow-diagram.mjs; do not edit) -->
```mermaid
flowchart LR
  ROOT -->|DIRECT| BRIEF
  ROOT -->|PLAN| PLAN
  BRIEF --> LOOP
  BRIEF --> PLAN
  BRIEF --> STOPPED
  PLAN --> LOOP
  PLAN --> STOPPED
  LOOP --> PLAN
  LOOP --> ACCEPT
  LOOP --> STOPPED
  ACCEPT --> LOOP
  ACCEPT --> PLAN
  ACCEPT --> DONE
  ACCEPT --> STOPPED
```
<!-- flow:end -->

```text
ROUTE     DIRECT: outcome, constraints and proof are clear and bounded   → BRIEF → LOOP
          PLAN: consequential uncertainty, or substantial work that
                planning can make mechanical                             → PLAN  → LOOP
          a DIRECT task whose open choices affect several outcomes replans
BRIEF     the root writes the dynamic builder's brief: change, protected behavior,
          permitted edits, decisive source, a probe and the outcomes
PLAN      the strong planner writes one plan file: settled decisions, exact
          mechanical work, open choices for the dynamic builder, outcomes
OUTCOMES  each one names a real input, the plausible failure and the observation
          that rules it out; DETERMINISTIC, HYBRID or JUDGMENT; at least one integrated
LOOP      builders implement → the root integrates → run checks on the real candidate
          → a fresh reviewer for the open HYBRID and JUDGMENT outcomes → verify
REPAIR    missing evidence: observe; a defect: repair; a broken approach: replan
ACCEPT    report changes, evidence and usage → the root asks once → only your
          explicit reply on a new turn records accept
```

**Two builders.** The **dynamic** builder handles work whose exact result cannot be stated in advance: it resolves local choices from the cited source and delivers the change in one pass. The **mechanical** builder applies an exact rule across an assigned scope and reports the first ambiguous case instead of guessing. A task can use either or both. When exploration must come first, the dynamic builder proves the rule and the mechanical builder applies it. The root generates each handoff with `packet dynamic|mechanical`, integrates the results and records each one with `build`. Builders also make every repair.

**Proof before building.** Every brief and plan carries a `probe`: a safe command that shows the intended check can actually run here, or an existing observation of it. A probe shows the check is feasible. It is never evidence that the product works. Each outcome is classified by what proves it: DETERMINISTIC needs complete code assertions, HYBRID needs assertions plus an independent interpretation, JUDGMENT needs an independent assessment of the observed result.

**Verdicts need evidence.** `run ID -- executable args...` runs a check against the integrated candidate and requires meaningful output. For the open HYBRID and JUDGMENT outcomes, `review-request` issues a token, and a new reviewer, given raw evidence but no builder verdicts, returns MET (positive evidence), NOT_MET (an observed discrepancy) or UNVERIFIED (the missing observation). A verdict is reused only while its evidence holds. When proof is unavailable, `review-request --diagnostic` lets a fresh reader report defects or missing evidence, but a diagnostic never grants MET.

**What the engine can and cannot attest.** The engine checks the order of steps, actor labels, review tokens and the files it hashes. It runs only the commands the root chooses. A request for a model is not proof that the host ran that model, and recorded submissions may differ from host calls. The host and operator remain responsible for real worker independence, for the adequacy of the proof and for reviewing commands before they run.

Run `node .cheapgpt/cheapgpt.mjs --help` for the command and input schemas and `node .cheapgpt/cheapgpt.mjs status` for the active task.

## Editions

Pick the edition that matches the harness you will run the root in. All three are in this repository and use the same engine, flow and cards. Only the profile's role lines, the installer and how workers are launched differ.

| Edition | Root runs in | Workers launched as | Instruction file | Needs |
| --- | --- | --- | --- | --- |
| `codex` | Codex | native Codex subagents (`spawn_agent`, fresh context) | `AGENTS.md` | Codex |
| `claude` | Claude Code | native `Agent` subagents with explicit model and effort | `CLAUDE.md` | Claude Code |
| `fusion` (formerly `exp`) | Claude Code | builders: persistent `codex exec` sessions; planner and reviewer: native `Agent` | `CLAUDE.md` | Claude Code, plus `codex` on `PATH` and logged in |

When the host exposes its own `delegate_task`, the root uses it with the assigned model and effort instead.

**Always pass `--edition` on install.** If you leave it out, a new project gets `codex`. `update`, `doctor` and `uninstall` detect the installed edition themselves. `update --edition <another>` is refused. To switch editions, run `uninstall`, then `install --edition <name>`.

**Fusion was called `exp` until 1.11.1.** `--edition exp` still works: it installs Fusion and says so. A project installed as `exp` is a Fusion project. `update` (or `install --edition exp|fusion`) migrates it in place without uninstalling. It keeps the profile, hook mode, your settings and the `cheapgpt/` records, and records `edition: "fusion"` and `migratedFrom` in `.cheapgpt/state.json`.

## Profiles

Install exactly one profile per project. The **root** column shows the recommended model. The session you actually run is always the root.

| Edition | Profile | Root (recommended) | Planner | Dynamic builder | Mechanical builder | Reviewer | Account |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `codex` | `cheap` | gpt-6.1-sol medium | gpt-6.1-sol xhigh | gpt-6.1-terra medium | gpt-6-luna max | gpt-6.1-terra medium | ChatGPT Plus |
| `codex` | `cheap-100` | gpt-6.1-sol medium | gpt-6-astra xhigh | gpt-6.1-terra max | gpt-6-luna max | gpt-6.1-terra medium | ChatGPT Pro |
| `claude` | `cheap` | Sonnet 5.5 medium | Opus 5.5 xhigh | Sonnet 5.5 medium | Haiku 5.5 xhigh | Sonnet 5.5 medium | Claude Max |
| `claude` | `cheap-100` | Sonnet 5.5 medium | Fable 5.1 xhigh | Sonnet 5.5 xhigh | Haiku 5.5 xhigh | Sonnet 5.5 medium | Claude Max |
| `fusion` | `cheap` | Sonnet 5.5 medium | Opus 5.5 xhigh | gpt-6.1-terra medium (`codex exec`) | gpt-6-luna max (`codex exec`) | Sonnet 5.5 medium | Claude Max + ChatGPT |
| `fusion` | `cheap-100` | Sonnet 5.5 medium | Fable 5.1 xhigh | gpt-6.1-terra max (`codex exec`) | gpt-6-luna max (`codex exec`) | Sonnet 5.5 medium | Claude Max + ChatGPT Pro |

| Role | Does |
| --- | --- |
| Root | routes the task, writes DIRECT briefs, integrates, runs checks and asks for acceptance; never implements |
| Planner | settles shared decisions once and allocates mechanical and dynamic work (PLAN route only) |
| Dynamic builder | resolves local choices and builds |
| Mechanical builder | applies exact rules |
| Reviewer | a fresh, read-only child per review that judges evidence |

`cheap` handles medium to hard tasks. `cheap-100` spends more on the planner and the dynamic builder for the hardest tasks. The installed policy tells the root never to silently substitute a costlier model and to report a role it cannot launch instead of simulating it. The `codex` edition also keeps `ultracheap`, a legacy profile, for existing installs (alias `ultra`). New installs should use `cheap`.

## cheapGPT and cLoop

[cLoop](https://github.com/Lycvrgvs/cLoop) is a different workflow: two independent models, a council, judge whether the agreed success was reached, and the root builds unless told otherwise. cheapGPT instead hands building to cheap models and sends the open judgments together to one fresh reviewer.

- cLoop can borrow cheapGPT's builders. Its `--builders cheap|cheap-100` rows are vendored from each cheapGPT edition's `editions/<edition>/profiles/roles.json`, which `tools/roles.mjs` generates from the profiles. cLoop's council stays in charge of planning and review.
- Standalone cheapGPT and standalone cLoop are never installed in the same project. If cLoop is present (`.cloop/state.json`, a `cloop:managed` block, or a cLoop hook), `install` and `update` stop before writing anything and print the choices: keep cLoop and use its `--builders` option, or uninstall cLoop with its own installer, then rerun the cheapGPT install.

## With Bridgecode

[Bridgecode](https://github.com/LycurgusxLycurgus/bridgecode-cli) can carry cheapGPT as an extension (`--extension cheapgpt:cheap` or `cheapgpt:cheap-100`), alone or together with `cloop:town|high`. Use either Bridgecode or standalone cheapGPT in a project, not both.

- Bridgecode installs from its own repository and its own README. It does not use this installer, and the cheapGPT engine described here is not installed.
- Inside Bridgecode the cheapGPT profile assigns the builder roles to the same models listed above. Bridgecode's own flow, engine and commands apply.
- If a project already has standalone cheapGPT, finish open cheapGPT tasks first and follow Bridgecode's README to replace it. Bridgecode removes only the files cheapGPT installed and leaves the `cheapgpt/` task records in place.

## For agents: install

Read this README completely and inspect the target project before acting. Install, update or uninstall only when the user asks. Use one package checkout (one version) for the dry-run, the operation and `doctor`.

1. **Confirm the scope.** cheapGPT is project-local. Never install it into a home directory or as a global skill. `--global` is refused. Never use the target project as the package checkout.
2. **Check for conflicts.** If the project has standalone cLoop or a Bridgecode install, stop and ask the user which package to keep (see above). If it has a `cheapgpt/` folder from 1.10.x or earlier, finish those tasks with the old version and move `cheapgpt/` outside the project before updating. The new engine starts a separate task history.
3. **Choose with the user.** Pick the edition from the harness you run in (Codex: `codex`, Claude Code: `claude`; offer `fusion` only when the user has a Codex login and wants Codex builders under a Claude Code root). Then pick one profile: `cheap` unless the work is among the hardest and the account allows `cheap-100`. Recommend from the tables above. Ask when the harness or account is unclear.
4. **Get the package.** Use Node.js 18 or newer and Git. Clone the release tag outside the project:

   ```sh
   git clone --branch v1.11.1 --depth 1 https://github.com/Lycvrgvs/cheapGPT.git <checkout>
   ```

   Or download the source archive of [v1.11.1](https://github.com/Lycvrgvs/cheapGPT/releases/tag/v1.11.1) and extract it into an empty directory outside the project. Use the absolute path of that directory as `<checkout>`. The installer needs `editions/`, `cards/` and the engine files beside `install.mjs`. There is no npm package and no global CLI.
5. **Dry-run, install, check.** From the target project:

   ```sh
   node <checkout>/install.mjs install --project . --edition codex --profile cheap --dry-run
   node <checkout>/install.mjs install --project . --edition codex --profile cheap
   node <checkout>/install.mjs doctor --project .
   ```

   Substitute the chosen edition and profile. `install` and `update` run `doctor` themselves and print the activation check lines. Never paste profile text into `AGENTS.md` or `CLAUDE.md` yourself, and never install a second profile.
6. **Hand over activation** (below). Then read the complete installed instruction file and follow it within your host's instruction hierarchy.

## Activation

`doctor` checks only the installation on disk. It cannot see whether the host loaded the hooks. Activation is confirmed only by a live turn.

- **Codex CLI (`codex`):** trust the project, review the cheapGPT hooks with `/hooks`, and set the root model (gpt-6.1-sol medium). In the Codex desktop app, use Review hooks or Settings > Hooks.
- **Claude Code (`claude`, `fusion`):** accept the workspace trust dialog, review the hooks with `/hooks` and `.claude/settings.json`, and set the root model with `/model` (Sonnet 5.5 medium). For `fusion`, check that `codex` runs and is logged in. The heartbeat names the active profile and edition.

After installing, `install` prints two lines: a resume check (`node .cheapgpt/cheapgpt.mjs hook-check --after <time>`) and a fallback `cheapGPT check <code>` line. Reopen the same conversation in the project and tell the agent you are back. The agent runs the resume check, matches the new hook receipt to your message and resumes. If the client cannot resume or the match is uncertain, send the `cheapGPT check <code>` line by itself. The agent confirms it only with a matching live receipt (`hook-check <code>` returns `confirmed: true`). Otherwise the hooks are not running: fix the trust or hook review before starting work. A receipt establishes local delivery only. With `--no-hooks`, the root records each user turn itself from the exact prompt.

## Using it

The root drives the engine from the project root. These commands help you inspect a task:

```sh
node .cheapgpt/cheapgpt.mjs status   # the current state and what is due
node .cheapgpt/cheapgpt.mjs report   # progress, open items and the next action; resume here after an interruption
node .cheapgpt/cheapgpt.mjs audit    # the full record, with exact commands and results, to standard output
```

The root opens each work reply with one line naming cheapGPT, the route and the current action. Structured input goes in JSON files under `cheapgpt/`, passed as `@cheapgpt/name.json`, or on standard input with `-`. Recovery commands are `note`, `correct` (back to LOOP from ACCEPT), `replan` (the approach failed) and `stop` (from any active state). Ask to stop at any time. Only your explicit reply on a new turn records acceptance, and merge, publication and deployment stay separate permissions.

## Reporting a problem

After a task is accepted or stopped, you can ask the root to report a problem you met. Only a transferable cheapGPT workflow failure is reported: a defect in the engine, cards, profile or hooks that would recur in another project. The product defect a task found and fixed is not. This works the same in every edition, Codex included.

```sh
node .cheapgpt/cheapgpt.mjs issue draft                      # citable record events and the finding schema, or "nothing substantiated to report"
node .cheapgpt/cheapgpt.mjs issue draft @cheapgpt/issue/finding.json   # the root's judgment; transferable false ends reporting
node .cheapgpt/cheapgpt.mjs issue preview
node .cheapgpt/cheapgpt.mjs issue consent "your exact reply"   # or: issue decline "your exact reply"
node .cheapgpt/cheapgpt.mjs issue submit
```

- **Finding.** `issue draft` numbers the record events a report may cite: refusals, failed checks, NOT_MET verdicts, corrections, replans, stops and your turns during the work. With none, the engine says there is nothing substantiated to report. The root then states its own judgment in a finding: whether the failure transfers to other projects and why. The engine checks structure and citations, not wording. `"transferable": false` records a product-only resolution: no draft, and `issue preview` refuses. A method finding needs a title, goal, reproduction steps with expected and observed results, the cause the cited events support apart from what stays uncertain, the remedy that worked and its proof, the general condition, a regression check that tells the defect from its fix, and your discoveries apart from agent actions. The engine renders it as a standalone report naming the cheapGPT version, edition and profile, with the cited events appended.
- **Preview.** The preview accepts only that rendered draft, unchanged. It refuses absolute and local paths, emails, credentials and secret assignments. It stores the exact bytes under `cheapgpt/issue/<sha256>.md` and shows you the report and its sha256. The root asks you once.
- **Consent.** Consent or decline must quote your reply on a new turn after the preview. Consent covers that sha256 only. A changed report needs a new preview and a new answer.
- **Submit.** `submit` sends those bytes once, on standard input, to the sink configured in `.cheapgpt/report-sink.json`: `{"command": [argv], "preview": [optional argv], "consent": "optional path"}`. If `command` holds `--consent <file>`, the consent record is also written there. Paths must stay inside the project. If the sink refuses, the root redacts the finding, drafts, previews and asks again. **Without that file nothing leaves the project:** you get the approved report to file yourself. cheapGPT never configures or contacts a tracker on its own.


## Update

```sh
git -C <checkout> fetch --tags && git -C <checkout> checkout v<new version>
node <checkout>/install.mjs update --project . --dry-run
node <checkout>/install.mjs update --project .
node <checkout>/install.mjs doctor --project .
```

Finish active tasks with the engine that started them before updating. When upgrading from 1.10.x or earlier, move the `cheapgpt/` runtime folder outside the project first and leave the hidden `.cheapgpt/` installation in place. `update` keeps the edition, the profile and the hook mode, and turns an `exp` install into `fusion` (see Editions). `--profile` changes the profile. After an update, check activation again with a live turn.

## Commands and options

```sh
node <checkout>/install.mjs install   --project . --edition codex|claude|fusion --profile cheap|cheap-100
node <checkout>/install.mjs --help [--edition …]   # editions, this edition's profiles and models, options
node <checkout>/install.mjs update    --project . [--profile …]
node <checkout>/install.mjs doctor    --project .
node <checkout>/install.mjs uninstall --project .
```

| Option | Effect |
| --- | --- |
| `--dry-run` | Validate and report without writing |
| `--force` | Overwrite a cheapGPT block that was edited by hand (review it first) |
| `--json` | Machine-readable output |
| `--no-hooks` / `--hooks` | Skip or install (default) the turn and compaction hooks |
| `--agents-md-limit 96k\|default` | `codex` only: raise Codex's `AGENTS.md` read limit for this project, or restore the default |

If you edit the managed block by hand, `doctor` fails and `update` and `uninstall` refuse until you pass `--force`.

Edition specifics:

- **`codex`** merges a marked `[features.multi_agent_v2]` block into `.codex/config.toml` (native multi-agent with model overrides, 30-minute default wait). Keys you already own are never overwritten, and the installer refuses to guess around dotted or duplicate tables. Codex reads at most 32 KiB of `AGENTS.md` and silently drops the rest. `doctor` warns when a long `AGENTS.md` of your own pushes the cheapGPT block past that limit. `--agents-md-limit 96k` then sets `project_doc_max_bytes = 98304` (Codex applies it to trusted projects). `--agents-md-limit default` and `uninstall` remove it.
- **`fusion`** adds `Bash(codex exec:*)` to `.claude/settings.json`. No `AGENTS.md` in the project may hold a cheapGPT block, because `codex exec` builders would load it as their own policy. `doctor` reports it if one does, and warns when `codex` is not on `PATH`.

## What it writes

```text
AGENTS.md (codex) / CLAUDE.md (claude, fusion) bounded block between <!-- cheapgpt:managed:start --> and :end -->
.cheapgpt/cheapgpt.mjs, .cheapgpt/flow.json, .cheapgpt/cards/   the engine, its flow and its cards
.cheapgpt/state.json                          edition, profile, hashes, hook mode and ownership records
codex:          .codex/config.toml (marked blocks), .codex/hooks.json, .codex/hooks/cheapgpt-turn.mjs
claude, fusion: .claude/settings.json (cheapGPT hook entries; fusion: the codex exec permission),
                .claude/hooks/cheapgpt-turn.mjs
```

Everything outside the markers stays yours, and `uninstall` removes only what cheapGPT installed. Your own files in `.cheapgpt/`, such as `report-sink.json`, stay. The prompt hook records each turn for `hook-check` and `audit` and returns a heartbeat naming the active profile and edition. On compaction, the Codex hook re-injects the managed block. Claude Code re-reads `CLAUDE.md` itself, so its hook adds only a short recovery reminder.

While a task runs, the engine keeps its records in `cheapgpt/` (state, events, packets, plans and evidence). Hooks can record your prompts, and commands and their output can contain private data. Keep these records out of commits, redact secrets before sharing, and preserve them until any audit is complete.

## Development

```sh
node tools/roles.mjs --check          # every edition's roles.json matches its profiles (CRLF checkouts too)
node tools/flow-diagram.mjs --check   # this README's diagram matches flow.json
node --test
```

Each edition's profiles live in `editions/<edition>/profiles/` (`catalog.json` and one policy file per profile). After changing a profile's role table, run `node tools/roles.mjs` to regenerate `roles.json`, which cLoop vendors for its builders. Fusion's is `editions/fusion/profiles/roles.json` (`"edition": "fusion"`); it was `editions/exp/` before 1.11.1. After changing `flow.json`, run `node tools/flow-diagram.mjs` to rewrite the diagram.
