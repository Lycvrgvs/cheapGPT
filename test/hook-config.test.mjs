import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as codex from "../editions/codex/install.mjs";
import * as claude from "../editions/claude/install.mjs";

for (const [edition, api] of Object.entries({ codex, claude })) {
  test(edition + " configured hooks in a non-Git project", async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "cheap hooks "));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = path.join(root, "nested folder", "child");
    await mkdir(cwd, { recursive: true });
    const dir = path.join(root, "." + edition);
    const file = path.join(dir, edition === "codex" ? "hooks.json" : "settings.json");
    const config = async () => JSON.parse(await readFile(file, "utf8"));
    const run = (...args) => api.run(["node", "install", ...args, "--project", root]);
    await run("install", "--profile", "cheap");
    const original = await config();
    const team = { type: "command", command: "echo team" };
    original.hooks.UserPromptSubmit[0].hooks.push(team);
    original.hooks.UserPromptSubmit[0].hooks[0].command =
      'node "$(git rev-parse --show-toplevel)/.' + edition + '/hooks/cheapgpt-turn.mjs"';
    await writeFile(file, JSON.stringify(original));
    assert.equal((await run("doctor")).ok, false);
    await run("update");
    const saved = await config();
    assert.deepEqual(saved.hooks.UserPromptSubmit[0].hooks, [team]);
    assert.equal((await run("doctor")).ok, true);
    const env = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    for (const event of ["UserPromptSubmit", "SessionStart"]) {
      const handler = saved.hooks[event].at(-1).hooks[0];
      const windows = process.platform === "win32";
      const command = windows && edition === "codex" ? handler.commandWindows : handler.command;
      assert.doesNotMatch(command, /git rev-parse/);
      const result = spawnSync(windows ? "powershell.exe" : "/bin/sh",
        windows ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-c", command],
        { cwd, env, encoding: "utf8", timeout: 15000, windowsHide: true,
          input: JSON.stringify({ cwd, prompt: 'First line\n' + 'prompt '.repeat(1800), hook_event_name: event, source: event === "SessionStart" ? "compact" : "" }) });
      assert.equal(result.status, 0, result.error?.message || result.stderr);
      assert.equal(JSON.parse(result.stdout).hookSpecificOutput.hookEventName, event);
    }
    const record = JSON.parse(await readFile(path.join(root, "cheapgpt/state.json"), "utf8"));
    assert.equal(record.turn, 1);
    assert.equal(record.prompt, "First line\n" + "prompt ".repeat(1800));
    const good = JSON.stringify(saved);
    if (edition === "codex") {
      const recovery = saved.hooks.SessionStart[0].hooks[0];
      const command = recovery.commandWindows;
      recovery.commandWindows = "echo stale";
      await writeFile(file, JSON.stringify(saved));
      assert.equal((await run("doctor")).ok, false);
      recovery.commandWindows = command;
    }
    saved.hooks.SessionStart[0].matcher = "startup";
    await writeFile(file, JSON.stringify(saved));
    assert.equal((await run("doctor")).ok, false);
    for (const bad of ["{", '{"hooks":[]}', '{"hooks":{"SessionStart":[{"hooks":{}}]}}']) {
      await writeFile(file, bad);
      assert.equal((await run("doctor")).ok, false);
      await assert.rejects(run("update"), { code: "HOOKS" });
      assert.equal(await readFile(file, "utf8"), bad);
    }
    await writeFile(file, good);
    await writeFile(path.join(dir, "hooks", api.HOOK_SCRIPT_NAME), "throw Error('untrusted')");
    assert.ok((await run("doctor")).warnings.some((w) => w.includes("hook script does not match")));
  });
}
