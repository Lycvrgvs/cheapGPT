// The entry point: --edition picks the installer and profiles; without it a project keeps its installed edition.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const install = (...args) => { const r = spawnSync(process.execPath, [path.join(ROOT, "install.mjs"), ...args], { encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; };
const project = () => fs.mkdtempSync(path.join(os.tmpdir(), "cg-ed-"));
const state = (dir) => JSON.parse(fs.readFileSync(path.join(dir, ".cheapgpt", "state.json"), "utf8"));

test("each edition installs its own instruction file and profile; update and doctor keep the installed edition", () => {
  const cases = { codex: ["AGENTS.md", /Root \| gpt-6\.1-sol, medium/, false], claude: ["CLAUDE.md", /Mechanical builder \| Haiku 5\.5, xhigh/, false], fusion: ["CLAUDE.md", /codex exec resume/, true] };
  for (const [edition, [file, marker, codexPermission]] of Object.entries(cases)) {
    const dir = project();
    try {
      const r = install("install", "--project", dir, "--profile", "cheap", "--edition", edition);
      assert.equal(r.code, 0, r.out);
      assert.match(fs.readFileSync(path.join(dir, file), "utf8"), marker);
      assert.equal(Boolean(state(dir).codexPermission), codexPermission);
      const u = install("update", "--project", dir, "--profile", "cheap-100");
      assert.equal(u.code, 0, u.out);
      assert.match(fs.readFileSync(path.join(dir, file), "utf8"), marker, `${edition}: update kept the edition`);
      assert.match(install("doctor", "--project", dir).out, /doctor: ok/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a plain install is codex; another --edition on an installed project, or an unknown one, is refused", () => {
  const dir = project();
  try {
    assert.equal(install("install", "--project", dir, "--profile", "cheap").code, 0);
    assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")) && !fs.existsSync(path.join(dir, "CLAUDE.md")));
    const other = install("update", "--project", dir, "--edition", "exp");
    assert.notEqual(other.code, 0); assert.match(other.out, /former name of the fusion edition[\s\S]*has the codex edition installed; to change it, run uninstall first, then install --edition fusion/);
    const unknown = install("install", "--project", project(), "--profile", "cheap", "--edition", "claude-edition");
    assert.notEqual(unknown.code, 0); assert.match(unknown.out, /unknown edition 'claude-edition'; the editions are codex, claude, fusion/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an exp project from 1.11.0 is the fusion edition: install --edition exp is accepted and update migrates in place", () => {
  const dir = project();
  try {
    assert.equal(install("install", "--project", dir, "--profile", "cheap", "--edition", "fusion").code, 0);
    // Make it what 1.11.0 wrote for --edition exp: no edition field, the old version, a user setting and task records.
    const statePath = path.join(dir, ".cheapgpt", "state.json"), settingsPath = path.join(dir, ".claude", "settings.json");
    const old = state(dir); delete old.edition; old.packageVersion = "1.11.0"; old.installedAt = "2026-01-01T00:00:00.000Z";
    fs.writeFileSync(statePath, JSON.stringify(old, null, 2) + "\n");
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")); settings.model = "sonnet"; settings.permissions.allow.push("Bash(npm test:*)");
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
    fs.mkdirSync(path.join(dir, "cheapgpt")); fs.writeFileSync(path.join(dir, "cheapgpt", "events.jsonl"), "{\"command\":\"turn\"}\n");
    fs.writeFileSync(path.join(dir, ".cheapgpt", "report-sink.json"), "{\"command\":[\"node\",\"sink.mjs\"]}\n");
    const doc = install("doctor", "--project", dir);
    assert.match(doc.out, /edition: fusion/); assert.match(doc.out, /state predates the fusion edition name; run update/);

    const again = install("install", "--project", dir, "--profile", "cheap", "--edition", "exp");
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /--edition exp is the former name of the fusion edition; installing fusion/);
    assert.match(again.out, /complete \(fusion edition, cheap\)/);
    assert.match(again.out, /migrated: exp -> fusion/);
    const after = state(dir);
    assert.equal(after.edition, "fusion"); assert.equal(after.packageVersion, "1.11.1"); assert.equal(after.profile, "cheap");
    assert.equal(after.installedAt, "2026-01-01T00:00:00.000Z");
    assert.deepEqual(after.migratedFrom && [after.migratedFrom.edition, after.migratedFrom.packageVersion], ["exp", "1.11.0"]);
    const s = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(s.model, "sonnet");
    assert.equal(s.permissions.allow.filter((p) => p === "Bash(codex exec:*)").length, 1);
    assert.equal(s.permissions.allow.includes("Bash(npm test:*)"), true);
    const hooks = JSON.stringify(s.hooks);
    assert.equal(hooks.split("cheapgpt-turn.mjs").length - 1, 2, "one heartbeat and one recovery hook");
    assert.equal(fs.readFileSync(path.join(dir, "cheapgpt", "events.jsonl"), "utf8"), "{\"command\":\"turn\"}\n");
    assert.ok(fs.existsSync(path.join(dir, ".cheapgpt", "report-sink.json")));
    const u = install("update", "--project", dir);
    assert.equal(u.code, 0, u.out); assert.doesNotMatch(u.out, /migrated:/, "the migration is recorded once");
    assert.deepEqual(state(dir).migratedFrom, after.migratedFrom);
    const ok = install("doctor", "--project", dir);
    assert.match(ok.out, /doctor: ok/); assert.doesNotMatch(ok.out, /predates/);
    const hook = spawnSync(process.execPath, [path.join(dir, ".claude", "hooks", "cheapgpt-turn.mjs")], { input: JSON.stringify({ cwd: dir, hook_event_name: "UserPromptSubmit", prompt: "hello" }), encoding: "utf8" });
    assert.match(JSON.parse(hook.stdout).hookSpecificOutput.additionalContext, /Active profile=cheap; edition=fusion;/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("help lists the editions and the installed catalog's profiles and models", () => {
  const codex = install("--help").out, fusion = install("--help", "--edition", "fusion").out;
  assert.match(codex, /CheapGPT 1\.11\.1 .*\(codex edition\)/); assert.match(codex, /fusion +Claude Code root and reviewers/); assert.match(codex, /exp +former name of fusion/);
  assert.match(codex, /cheap-100 +ChatGPT Pro, hardest tasks +root=sol-6\.1-medium/);
  assert.match(fusion, /\(fusion edition\)/); assert.match(fusion, /cheap-100 +Claude Max \+ ChatGPT Pro, hardest tasks +root=sonnet-5\.5-medium planner=Fable 5\.1-xhigh/);
  assert.match(fusion, /Bash\(codex exec:\*\) permission/);
  assert.doesNotMatch(fusion, /Opus 5\.5 medium|root=Opus/);
  assert.match(install("--edition", "exp", "--help").out, /\(fusion edition\)/);
});
