import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nodeTest from "node:test";

import {
  END_MARKER,
  START_MARKER,
  applyManagedBlock,
  buildManagedBlock,
  cheapgptHookCount,
  extractManagedRegion,
  extractProfileFromBlock,
  loadProfile,
  mergeCheapgptHooks,
  run,
  sha256,
} from "../editions/claude/install.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = path.join(ROOT, "install.mjs");
const HOOK = path.join(ROOT, "editions", "claude", "hooks", "cheapgpt-turn.mjs");
// The claude and fusion (formerly exp) editions share the Claude Code installer and hook; each has its own profiles.
const EDITIONS = [
  { id: "claude", unique: { cheap: ["Dynamic builder | Sonnet 5.5, medium", ["Dynamic builder | Sonnet 5.5, xhigh"]], "cheap-100": ["Dynamic builder | Sonnet 5.5, xhigh", ["Dynamic builder | Sonnet 5.5, medium"]] }, cheap100: /Planner \| Fable 5\.1, xhigh/ },
  { id: "fusion", unique: { cheap: ["Dynamic builder | gpt-6.1-terra, medium", ["Dynamic builder | gpt-6.1-terra, max"]], "cheap-100": ["Dynamic builder | gpt-6.1-terra, max", ["Dynamic builder | gpt-6.1-terra, medium"]] }, cheap100: /Planner \| Fable 5\.1, xhigh/ },
];

async function tempDir() {
  return mkdtemp(path.join(os.tmpdir(), "cheapgpt-"));
}


function countMarkers(text) {
  return {
    start: text.split(START_MARKER).length - 1,
    end: text.split(END_MARKER).length - 1,
  };
}

for (const E of EDITIONS) {
const DATA = path.join(ROOT, "editions", E.id);
const test = (name, fn) => nodeTest(`${E.id}: ${name}`, fn);
async function cli(project, args) {
  return run(["node", INSTALL, ...args, "--project", project], { sourceRoot: DATA });
}

test("empty repository install creates AGENTS.md, one block, state, and doctor passes", async () => {
  const dir = await tempDir();
  try {
    const result = await cli(dir, ["install", "--profile", "cheap"]);
    assert.equal(result.ok, true);
    const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    const markers = countMarkers(agents);
    assert.equal(markers.start, 1);
    assert.equal(markers.end, 1);
    const profile = await loadProfile("cheap", DATA);
    const inner = extractProfileFromBlock(agents, "cheap");
    assert.equal(inner, profile.body.trim());
    assert.match(agents, /Root \| Sonnet 5\.5, medium/);
    assert.doesNotMatch(agents, /sol-6-high/);
    assert.doesNotMatch(agents, /sol-6-xhigh/);
    assert.doesNotMatch(agents, /sol-6-max/);
    assert.doesNotMatch(agents, /gpt-5\.6-sol xhigh/);
    const state = JSON.parse(await readFile(path.join(dir, ".cheapgpt", "state.json"), "utf8"));
    assert.equal(state.profile, "cheap");
    assert.equal(state.hookMode, "claude");
    const region = extractManagedRegion(agents);
    assert.equal(state.managedBlockSha256, sha256(region.block));
    assert.equal(existsSync(path.join(dir, ".claude", "hooks", "cheapgpt-turn.mjs")), true);
    const doctor = await cli(dir, ["doctor"]);
    assert.equal(doctor.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("existing AGENTS.md user instructions survive installation", async () => {
  const dir = await tempDir();
  try {
    const original = "# Repository Rules\n\nRun npm test before completion.\n";
    await writeFile(path.join(dir, "CLAUDE.md"), original);
    await cli(dir, ["install", "--profile", "cheap"]);
    const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    assert.match(agents, /Run npm test before completion\./);
    assert.match(agents, /Root \| Sonnet 5\.5, medium/);
    assert.ok(agents.startsWith("# Repository Rules"));
    const markers = countMarkers(agents);
    assert.equal(markers.start, 1);
    assert.equal(markers.end, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("install is idempotent and never duplicates the managed block", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const first = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    await cli(dir, ["install", "--profile", "cheap"]);
    const second = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    const markers = countMarkers(second);
    assert.equal(markers.start, 1);
    assert.equal(markers.end, 1);
    assert.equal(extractManagedRegion(first).block, extractManagedRegion(second).block);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("each profile installs only that profile's unique profile text", async () => {
  const cases = [
    ["cheap", ...E.unique.cheap],
    ["cheap-100", ...E.unique["cheap-100"]],
  ];
  for (const [profile, unique, absent] of cases) {
    const dir = await tempDir();
    try {
      await cli(dir, ["install", "--profile", profile, "--no-hooks"]);
      const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
      assert.match(agents, new RegExp(unique.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      for (const other of absent) {
        assert.equal(agents.includes(other), false, `${profile} unexpectedly contains ${other}`);
      }
      const loaded = await loadProfile(profile, DATA);
      assert.equal(extractProfileFromBlock(agents, profile), loaded.body.trim());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("update replaces only CheapGPT-owned content and can switch profiles", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "CLAUDE.md"), "Keep me.\n");
    await cli(dir, ["install", "--profile", "cheap"]);
    await cli(dir, ["update", "--profile", "cheap-100"]);
    const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    assert.match(agents, /Keep me\./);
    assert.match(agents, E.cheap100);
    assert.match(agents, /Mechanical builder/);
    assert.doesNotMatch(agents, /roughly 5000 tokens/);
    assert.equal(countMarkers(agents).start, 1);
    const state = JSON.parse(await readFile(path.join(dir, ".cheapgpt", "state.json"), "utf8"));
    assert.equal(state.profile, "cheap-100");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("modified managed block fails doctor and update unless --force", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const agentsPath = path.join(dir, "CLAUDE.md");
    const agents = await readFile(agentsPath, "utf8");
    await writeFile(agentsPath, agents.replace("## Launch", "## TAMPERED_VETO"));
    const doctor = await cli(dir, ["doctor"]);
    assert.equal(doctor.ok, false);
    await assert.rejects(() => cli(dir, ["update"]), /modified by hand/);
    const forced = await cli(dir, ["update", "--force"]);
    assert.equal(forced.ok, true);
    const restored = await readFile(agentsPath, "utf8");
    assert.match(restored, /## Launch/);
    assert.doesNotMatch(restored, /TAMPERED/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("malformed markers fail without modifying the file", async () => {
  const dir = await tempDir();
  try {
    const broken = `# Rules\n\n${START_MARKER}\npartial\n`;
    await writeFile(path.join(dir, "CLAUDE.md"), broken);
    await assert.rejects(() => cli(dir, ["install", "--profile", "cheap"]), /malformed/);
    const after = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    assert.equal(after, broken);
    assert.equal(existsSync(path.join(dir, ".cheapgpt", "state.json")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("duplicate managed blocks fail safely", async () => {
  const dir = await tempDir();
  try {
    const profile = await loadProfile("cheap", DATA);
    const block = buildManagedBlock("cheap", profile.body);
    await writeFile(path.join(dir, "CLAUDE.md"), block + "\n" + block);
    await assert.rejects(() => cli(dir, ["install", "--profile", "cheap"]), /malformed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("uninstall removes CheapGPT files and preserves user instructions", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "CLAUDE.md"), "User rules stay.\n");
    await cli(dir, ["install", "--profile", "cheap-100"]);
    await cli(dir, ["uninstall"]);
    const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    assert.match(agents, /User rules stay\./);
    assert.equal(agents.includes(START_MARKER), false);
    assert.equal(existsSync(path.join(dir, ".cheapgpt", "state.json")), false);
    assert.equal(existsSync(path.join(dir, ".claude", "hooks", "cheapgpt-turn.mjs")), false);
    const hooksRaw = await readFile(path.join(dir, ".claude", "settings.json"), "utf8").catch(() => "{}");
    const counts = cheapgptHookCount(hooksRaw);
    assert.equal(counts.heartbeat, 0);
    assert.equal(counts.recovery, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("dry-run never mutates the filesystem", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "CLAUDE.md"), "untouched\n");
    const result = await cli(dir, ["install", "--profile", "cheap", "--dry-run"]);
    assert.equal(result.dryRun, true);
    assert.equal(await readFile(path.join(dir, "CLAUDE.md"), "utf8"), "untouched\n");
    assert.equal(existsSync(path.join(dir, ".cheapgpt")), false);
    assert.equal(existsSync(path.join(dir, ".claude")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("failed transaction restores original project files", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "CLAUDE.md"), "original\n");
    const previous = process.env.CHEAPGPT_FAIL_AFTER;
    process.env.CHEAPGPT_FAIL_AFTER = "state";
    try {
      await assert.rejects(() => cli(dir, ["install", "--profile", "cheap"]), /induced failure/);
    } finally {
      if (previous == null) delete process.env.CHEAPGPT_FAIL_AFTER;
      else process.env.CHEAPGPT_FAIL_AFTER = previous;
    }
    assert.equal(await readFile(path.join(dir, "CLAUDE.md"), "utf8"), "original\n");
    assert.equal(existsSync(path.join(dir, ".cheapgpt", "state.json")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unrelated existing hooks survive and CheapGPT hooks are idempotent", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".claude"), { recursive: true });
    const existing = {
      description: "team hooks",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "echo team", statusMessage: "team-bash" }],
          },
        ],
      },
    };
    await writeFile(path.join(dir, ".claude", "settings.json"), JSON.stringify(existing, null, 2));
    await cli(dir, ["install", "--profile", "cheap"]);
    await cli(dir, ["install", "--profile", "cheap"]);
    const hooks = JSON.parse(await readFile(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.equal(hooks.hooks.PreToolUse[0].hooks[0].statusMessage, "team-bash");
    const counts = cheapgptHookCount(JSON.stringify(hooks));
    assert.equal(counts.heartbeat, 1);
    assert.equal(counts.recovery, 1);
    await cli(dir, ["uninstall"]);
    const after = JSON.parse(await readFile(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.equal(after.hooks.PreToolUse[0].hooks[0].command, "echo team");
    assert.equal(after.hooks.UserPromptSubmit, undefined);
    assert.equal(after.hooks.SessionStart, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--global is refused", async () => {
  const dir = await tempDir();
  try {
    await assert.rejects(
      () => cli(dir, ["install", "--profile", "cheap", "--global"]),
      /project-local only/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildManagedBlock wrapper stays short and preserves profile bytes", async () => {
  const profile = await loadProfile("cheap-100", DATA);
  const block = buildManagedBlock("cheap-100", profile.body);
  assert.ok(block.startsWith(START_MARKER));
  assert.ok(block.includes(END_MARKER));
  assert.equal(extractProfileFromBlock(block, "cheap-100"), profile.body.trim());
  assert.equal(applyManagedBlock("", block), block.endsWith("\n") ? block : `${block}\n`);
});

function runHook(cwd, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (d) => stdout.push(d));
    child.stderr.on("data", (d) => stderr.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

test("heartbeat hook uses nested Claude Code contract and includes prompt_id", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const result = await runHook(dir, {
      hook_event_name: "UserPromptSubmit",
      cwd: dir,
      model: "claude-opus-5-5",
      prompt_id: "turn-abc-123",
    });
    assert.equal(result.code, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.additionalContext, undefined);
    assert.equal(payload.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    const ctx = payload.hookSpecificOutput.additionalContext;
    assert.equal(typeof ctx, "string");
    assert.match(ctx, /CheapGPT heartbeat: the CheapGPT hook ran for prompt_id=turn-abc-123/);
    assert.match(ctx, /Active profile=cheap/);
    assert.match(ctx, /preferred root=sonnet-5\.5-medium/);
    assert.match(ctx, /cheapGPT cheap\./);
    assert.doesNotMatch(ctx, /PLANNING MODE:/);
    assert.doesNotMatch(ctx, /IMPLEMENTATION MODE:/);
    assert.ok(ctx.length < 6000);
    assert.doesNotMatch(ctx, /You are the persistent Luna xHigh root orchestrator/);
    assert.doesNotMatch(ctx, /stop and ask the user to switch/);
    assert.doesNotMatch(ctx, /remain idle/);
    assert.doesNotMatch(ctx, /If this slug is not that root/);
    assert.doesNotMatch(ctx, /do not spawn Astra/);
    assert.match(ctx, /do not request substitute-root approval/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("compact recovery emits a short reminder and relies on CLAUDE.md reload", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const agents = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    const block = extractManagedRegion(agents).block;
    const result = await runHook(dir, {
      hook_event_name: "SessionStart",
      source: "compact",
      cwd: dir,
    });
    assert.equal(result.code, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.additionalContext, undefined);
    assert.equal(payload.hookSpecificOutput.hookEventName, "SessionStart");
    const ctx = payload.hookSpecificOutput.additionalContext;
    assert.match(ctx, /CheapGPT recovery: SessionStart source=compact/);
    assert.ok(!ctx.includes(block.trim()));
    assert.ok(ctx.length <= 10000);
    assert.match(ctx, /cheapGPT cheap\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("malformed CheapGPT state fails safely without blocking", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".cheapgpt"), { recursive: true });
    await writeFile(path.join(dir, ".cheapgpt", "state.json"), "{not-json");
    const result = await runHook(dir, {
      hook_event_name: "UserPromptSubmit",
      cwd: dir,
    });
    assert.equal(result.code, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.continue, true);
    assert.match(payload.systemMessage, /unreadable/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mergeCheapgptHooks refuses malformed hooks.json", () => {
  assert.throws(() => mergeCheapgptHooks("{bad", true), /not valid JSON/);
});

test("claude profiles keep their structure and use only Claude Code mechanics", async () => {
  for (const id of ["cheap", "cheap-100"]) {
    const text = await readFile(path.join(DATA, "profiles", `${id}.md`), "utf8");
    for (const need of [/## Launch/, /## Standalone/, /\.cheapgpt\/cheapgpt\.mjs/, /init DIRECT/, /init PLAN/,
      /LOOP and ACCEPT/, /DETERMINISTIC/, /HYBRID/, /JUDGMENT/, /Builders implement every change and repair/,
      /native `Agent`/, /SendMessage/, /Reviewer \| Sonnet 5\.5, medium/]) assert.match(text, need);
    assert.doesNotMatch(text, /\bADOPT\b|loop-breaker|\| Breaker \|/i);
    assert.ok(text.includes(id === "cheap" ? "Planner | Opus 5.5, xhigh" : "Planner | Fable 5.1, xhigh"));
    for (const bad of [/spawn_agent/, /fork_turns/, /wait_agent/, /gpt-6\.1-sol/, /Astra/, /AGENTS\.md/]) assert.doesNotMatch(text, bad);
  }
});

test("catalog carries one turn reminder per profile and no full modes", async () => {
  const catalog = JSON.parse(await readFile(path.join(DATA, "profiles", "catalog.json"), "utf8"));
  for (const id of ["cheap", "cheap-100"]) {
    const meta = catalog.profiles[id];
    assert.ok(meta.planningMode.startsWith(`cheapGPT ${id}.`));
    assert.match(meta.planningMode, /DIRECT briefs dynamic.*PLAN uses the strong planner.*independent review.*Only the user accepts/);
    assert.equal(meta.implementationMode, "");
    assert.doesNotMatch(meta.planningMode, /PLANNING MODE:/);
    assert.doesNotMatch(meta.planningMode, /IMPLEMENTATION MODE:/);
    assert.ok(meta.planningMode.length < 4000);
  }
});

if (E.id === "claude") test("profiles route only Claude models", async () => {
  for (const id of ["cheap", "cheap-100"]) {
    const text = await readFile(path.join(DATA, "profiles", `${id}.md`), "utf8");
    assert.doesNotMatch(text, /gpt-6|Terra|Luna|codex/);
  }
  assert.equal(existsSync(path.join(DATA, "profiles", "ultracheap.md")), false);
});

if (E.id === "fusion") test("profiles route implementers through Codex CLI", async () => {
  for (const id of ["cheap", "cheap-100"]) {
    const text = await readFile(path.join(DATA, "profiles", `${id}.md`), "utf8");
    for (const need of [/gpt-6\.1-terra/, /gpt-6-luna, max/, /codex exec resume/, /cheapgpt\/runs\//]) assert.match(text, need);
  }
  assert.equal(existsSync(path.join(DATA, "profiles", "ultracheap.md")), false);
});

test("install adds the codex permission only on fusion, and uninstall removes it", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const s = JSON.parse(await readFile(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.equal((s.permissions?.allow || []).includes("Bash(codex exec:*)"), E.id === "fusion");
    await cli(dir, ["uninstall"]);
    const raw = await readFile(path.join(dir, ".claude", "settings.json"), "utf8").catch(() => "{}");
    assert.ok(!raw.includes("codex exec"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("doctor warns when installed packageVersion or hook script is stale", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const statePath = path.join(dir, ".cheapgpt", "state.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    state.packageVersion = "1.1.0";
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
    await writeFile(path.join(dir, ".claude", "hooks", "cheapgpt-turn.mjs"), "export default 'stale';\n");
    const doctor = await cli(dir, ["doctor"]);
    assert.equal(doctor.ok, true);
    assert.ok(doctor.warnings.some((w) => /packageVersion 1\.1\.0/.test(w)));
    assert.ok(doctor.warnings.some((w) => /hook script does not match current sources/.test(w)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("settings.json merge preserves unrelated keys and hooks", async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, ".claude"), { recursive: true });
    await writeFile(path.join(dir, ".claude", "settings.json"), JSON.stringify({ model: "opus", env: { A: "1" } }, null, 2));
    await cli(dir, ["install", "--profile", "cheap"]);
    const s = JSON.parse(await readFile(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.equal(s.model, "opus");
    assert.equal(s.env.A, "1");
    assert.equal(s.hooks.SessionStart[0].matcher, "compact");
    assert.match(s.hooks.UserPromptSubmit[0].hooks[0].command, /\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/cheapgpt-turn\.mjs/);
    await cli(dir, ["uninstall"]);
    const after = JSON.parse(await readFile(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.equal(after.model, "opus");
    assert.equal(after.hooks?.UserPromptSubmit, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("profiles/roles.json matches the profiles and marks one dynamic and one mechanical builder", async () => {
  const { rolesText, buildRoles } = await import("../tools/roles.mjs");
  const { rolesCurrent } = await import("../tools/roles.mjs");
  const published = await readFile(path.join(DATA, "profiles", "roles.json"), "utf8");
  assert.ok(rolesCurrent(published, DATA), "roles.json is out of date; run node tools/roles.mjs");
  assert.equal(rolesText(DATA).includes("\r"), false);
  const roles = buildRoles(DATA);
  assert.deepEqual(Object.keys(roles.profiles), ["cheap", "cheap-100"]);
  for (const id of ["cheap", "cheap-100"]) {
    const builders = roles.profiles[id].filter((r) => r.builder);
    assert.deepEqual(builders.map((r) => r.builder).sort(), ["dynamic", "mechanical"]);
    for (const r of builders) assert.ok(r.model && r.effort && r.runAs);
  }
});

test("install and update stop before writing when cLoop is installed", async () => {
  const withState = await tempDir();
  const withBlock = await tempDir();
  const withHook = await tempDir();
  try {
    await mkdir(path.join(withState, ".cloop"), { recursive: true });
    await writeFile(path.join(withState, ".cloop", "state.json"), "{}\n");
    await assert.rejects(cli(withState, ["install", "--profile", "cheap"]), (err) => {
      assert.match(err.message, /cLoop is installed in this project/);
      assert.match(err.message, /--builders cheap/);
      assert.match(err.message, /install\.mjs uninstall --project \./);
      return true;
    });
    assert.equal(existsSync(path.join(withState, ".cheapgpt")), false);
    assert.equal(existsSync(path.join(withState, "AGENTS.md")) || existsSync(path.join(withState, "CLAUDE.md")), false);

    await writeFile(path.join(withBlock, "AGENTS.md"), "<!-- cloop:managed:start -->\nx\n<!-- cloop:managed:end -->\n");
    await assert.rejects(cli(withBlock, ["install", "--profile", "cheap-100"]), /cloop:managed block in AGENTS\.md[\s\S]*--builders cheap-100/);
    assert.equal(existsSync(path.join(withBlock, ".cheapgpt")), false);

    await cli(withHook, ["install", "--profile", "cheap"]);
    await mkdir(path.join(withHook, ".claude", "hooks"), { recursive: true });
    await writeFile(path.join(withHook, ".claude", "hooks", "cloop-turn.mjs"), "\n");
    await assert.rejects(cli(withHook, ["update"]), /cLoop is installed in this project/);
  } finally {
    for (const dir of [withState, withBlock, withHook]) await rm(dir, { recursive: true, force: true });
  }
});

test("install copies the flow tool, doctor checks it, update refreshes it, uninstall removes it", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const tool = path.join(dir, ".cheapgpt", "cheapgpt.mjs");
    const source = await readFile(path.join(ROOT, "cheapgpt.mjs"), "utf8");
    assert.equal(await readFile(tool, "utf8"), source);
    assert.equal((await cli(dir, ["doctor"])).ok, true);
    await writeFile(tool, "// stale\n");
    const stale = await cli(dir, ["doctor"]);
    assert.ok(stale.warnings.some((w) => /cheapgpt\.mjs does not match current sources/.test(w)));
    await rm(tool);
    assert.ok((await cli(dir, ["doctor"])).issues.some((i) => /missing \.cheapgpt\/cheapgpt\.mjs/.test(i)));
    await cli(dir, ["update"]);
    assert.equal(await readFile(tool, "utf8"), source);
    await cli(dir, ["uninstall"]);
    assert.equal(existsSync(tool), false);
    assert.equal(existsSync(path.join(dir, ".cheapgpt")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("install copies the engine's flow and cards, doctor checks them, update repairs them, uninstall removes them", async () => {
  const dir = await tempDir();
  try {
    await cli(dir, ["install", "--profile", "cheap"]);
    const flow = path.join(dir, ".cheapgpt", "flow.json"), cards = path.join(dir, ".cheapgpt", "cards");
    assert.equal(await readFile(flow, "utf8"), await readFile(path.join(ROOT, "flow.json"), "utf8"));
    assert.equal(await readFile(path.join(cards, "review.md"), "utf8"), await readFile(path.join(ROOT, "cards", "review.md"), "utf8"));
    assert.equal((await cli(dir, ["doctor"])).ok, true);
    await writeFile(path.join(cards, "stale.md"), "old card\n");
    await rm(path.join(cards, "plan.md"));
    const doc = await cli(dir, ["doctor"]);
    assert.ok(doc.issues.some((i) => /missing \.cheapgpt\/cards\/plan\.md/.test(i)));
    assert.ok(doc.warnings.some((w) => /\.cheapgpt\/cards\/stale\.md is not in current sources/.test(w)));
    await cli(dir, ["update"]);
    assert.equal(existsSync(path.join(cards, "plan.md")), true);
    assert.equal(existsSync(path.join(cards, "stale.md")), false);
    assert.equal((await cli(dir, ["doctor"])).ok, true);
    await cli(dir, ["uninstall"]);
    assert.equal(existsSync(path.join(dir, ".cheapgpt")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
}
