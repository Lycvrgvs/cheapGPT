// A Windows checkout with core.autocrlf=true has CRLF profiles and roles.json. The roles check, the profile parser and
// both installers must treat it exactly like an LF checkout: same roles, LF managed blocks, no stray \r in CLAUDE.md
// or AGENTS.md.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRoles, rolesCurrent, rolesText, parseRoles } from "../tools/roles.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function crlfCopy(t, edition) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-crlf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(ROOT, "editions", edition, "profiles"), dst = path.join(dir, "profiles");
  fs.mkdirSync(dst);
  for (const f of fs.readdirSync(src)) {
    const text = fs.readFileSync(path.join(src, f), "utf8").replace(/\r?\n/g, "\r\n");
    fs.writeFileSync(path.join(dst, f), text);
  }
  return dir;
}

for (const edition of ["codex", "claude", "fusion"]) {
  test(`${edition}: CRLF profiles give the same roles, and a CRLF roles.json is current`, (t) => {
    const lfRoot = path.join(ROOT, "editions", edition), crlfRoot = crlfCopy(t, edition);
    assert.deepEqual(buildRoles(crlfRoot), buildRoles(lfRoot));
    assert.equal(rolesText(crlfRoot).includes("\r"), false);
    assert.ok(rolesCurrent(fs.readFileSync(path.join(crlfRoot, "profiles", "roles.json"), "utf8"), crlfRoot));
    assert.equal(rolesCurrent("{}\r\n", crlfRoot), false, "a stale file is still stale");
  });
}

test("parseRoles reads a CRLF roles table", () => {
  const rows = parseRoles("x\r\n| Role | Model | Run as | Does |\r\n|---|---|---|---|\r\n| Root | M, medium (recommended) | this session | r |\r\n\r\n");
  assert.deepEqual(rows, [{ role: "Root", model: "M", effort: "medium", runAs: "this session" }]);
});

for (const [edition, installer, file] of [["fusion", "claude", "CLAUDE.md"], ["claude", "claude", "CLAUDE.md"], ["codex", "codex", "AGENTS.md"]]) {
  test(`${edition}: installing from CRLF profiles writes an LF managed block that doctor accepts`, async (t) => {
    const source = crlfCopy(t, edition);
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "cg-crlf-proj-"));
    t.after(() => fs.rmSync(project, { recursive: true, force: true }));
    const { run, doctorProject } = await import(`../editions/${installer}/install.mjs`);
    await run(["node", "install.mjs", "install", "--project", project, "--profile", "cheap"], { sourceRoot: source });
    const text = fs.readFileSync(path.join(project, file), "utf8");
    assert.equal(text.includes("\r"), false, `${file} has CR characters`);
    assert.match(text, /^PROFILE: cheap\n/m);
    const doctor = await doctorProject(project, source);
    assert.equal(doctor.ok, true, doctor.issues.join("; "));
    assert.ok(!doctor.warnings.some((w) => /does not match current CheapGPT profile sources/.test(w)), doctor.warnings.join("; "));
  });
}
