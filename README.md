# cheapGPT mini-engine

A project-local workflow for Codex and Claude Code. A mid-tier root coordinates
work, a strong planner settles consequential choices, and inexpensive builders
implement the change. Compare the total cost per accepted result, including
retries and review. Savings have not yet been measured.

## Install cheapGPT 1.11.0

Download [v1.11.0](https://github.com/Lycvrgvs/cheapGPT/releases/tag/v1.11.0) and extract the source archive. Run the installer from the
target project. Keep the installer checkout outside it. Choose **codex** for
Codex, **claude** for Claude Code, or **exp** for Claude Code with Codex CLI
builders. Start with the **cheap** profile. **cheap-100** spends more on
harder decisions. The installed policy lists the model assignments.

```sh
node /path/to/cheapGPT/install.mjs install --project . --edition codex --profile cheap --dry-run
node /path/to/cheapGPT/install.mjs install --project . --edition codex --profile cheap
node /path/to/cheapGPT/install.mjs doctor --project .
```

Follow the live hook check below before starting work.

## The flow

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

DIRECT sends a bounded brief to the dynamic builder. PLAN asks a strong
planner to separate exact mechanical work from choices for the dynamic
builder. Use either builder or both. Combine their work before verification.
The root coordinates and verifies. It never implements the change.

Run assertions against the actual result. A fresh cheap reviewer decides
every hybrid or judgment item. Reuse a verdict only while its evidence
holds. Missing evidence calls for observation, a defect for repair, and a
broken approach for a focused return to the planner. Show the verified
result to the user before recording acceptance.

## Local evidence

From the project root, run these commands to inspect progress and export
the audit to standard output.

```sh
node .cheapgpt/cheapgpt.mjs status
node .cheapgpt/cheapgpt.mjs audit
```

The installation lives in `.cheapgpt/`. Runtime evidence lives in
`cheapgpt/`. Hooks can record user prompts. Commands and their output
can contain private data. Keep records out of commits
and redact secrets before sharing. Preserve the evidence until the audit is
complete. A request for a model is not proof that the host ran that model.

## Install / update / doctor / uninstall

Upgrading from 1.10.x or earlier? Finish any active task with the old version first. If you have a runtime folder named `cheapgpt/`, preserve it outside the project before updating. The new engine starts a separate task history. Leave the hidden `.cheapgpt/` installation in place.

Requires Node 18+ and a checkout of this repo (so `editions/` and the engine files sit beside `install.mjs`). No npm publish, no `npm install`, no global CLI. To pin a release, clone its tag: `git clone --branch v<version> https://github.com/Lycvrgvs/cheapGPT`.

```bash
node /path/to/cheapGPT/install.mjs install --project . --edition claude --profile cheap
node /path/to/cheapGPT/install.mjs update --project .
node /path/to/cheapGPT/install.mjs update --project . --profile cheap-100
node /path/to/cheapGPT/install.mjs doctor --project .
node /path/to/cheapGPT/install.mjs uninstall --project .
```

Useful flags:

```text
--edition codex|claude|exp
                the edition to install (default codex); update, doctor and uninstall keep the project's own
--dry-run       validate and print the plan; write nothing
--force         overwrite a CheapGPT block you edited by hand
--json          machine-readable output
--no-hooks      instruction file only (no heartbeat/recovery hooks)
--hooks         install hooks (default)
--agents-md-limit 96k|default   (codex)
                raise Codex's AGENTS.md read limit for this project to 96 KiB, or restore 32 KiB
```

### Large AGENTS.md files (codex)

Codex reads at most 32 KiB of `AGENTS.md` per project (`project_doc_max_bytes`) and silently drops the rest. A long `AGENTS.md` of your own can push CheapGPT's rules past the cut. `doctor` warns when that happens. Fix it with:

```bash
node /path/to/cheapGPT/install.mjs update --project . --agents-md-limit 96k
```

This writes `project_doc_max_bytes = 98304` into the project's `.codex/config.toml` (Codex applies it to trusted projects). `--agents-md-limit default` removes it, and so does `uninstall`.

`--global` is rejected on purpose.

If you hand-edit the managed block, `doctor` fails and `update`/`uninstall` refuse until `--force`.

## Local checks

```sh
node tools/roles.mjs --check
node tools/flow-diagram.mjs --check
node --test
```

## Verification and recovery

Install and update run doctor automatically. The same procedure applies to
a local checkout, an extracted release ZIP or a GitHub checkout containing
this version. Use the installer from the same source throughout.

- Codex CLI: open the project, trust it and review the commands in /hooks.
- Codex desktop: use Review hooks or Settings > Hooks.
- Claude Code and exp: trust the workspace and inspect /hooks and
  .claude/settings.json. Other clients may have separate controls.

After installing, close and reopen the same conversation in this project.
Review and enable the expected hooks. Tell the agent you are back.
The agent runs the hook-check --after command printed before the pause,
matches the new hook prompt to your message and resumes the task.
If the client cannot resume or the match is uncertain, send the fallback
cheapGPT check line from doctor by itself and verify the matching code.
A receipt establishes local delivery only.

Use `node .cheapgpt/cheapgpt.mjs --help` to inspect the command and input schema. Prefer JSON files
under cheapgpt/ passed as @cheapgpt/name.json, or use - for standard input.
Check a proposed probe before authorizing it. Include only read-only
commands or existing observations that demonstrate the required capability.
A probe is never evidence of the completed product.

If evidence is unavailable, review-request --diagnostic can collect defects
or missing observations. A diagnostic cannot establish a pass. Resume from
report after interruption and inspect audit for exact commands and results.
Reported work counts recorded submissions, which may differ from host calls.
