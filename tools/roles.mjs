#!/usr/bin/env node
// Generates editions/<edition>/profiles/roles.json, the published roles table of each edition (cLoop reads it for
// its --builders option). Each is derived from the roles table (header "| Role | Model | Run as | Does |") of that
// edition's profiles/cheap.md and profiles/cheap-100.md.
//
//   node tools/roles.mjs           write every edition's roles.json
//   node tools/roles.mjs --check   exit 1 if any is out of date
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EDITIONS = ["codex", "claude", "exp"];
const PROFILES = ["cheap", "cheap-100"];
const EDITION = { codex: "codex", "claude-exp": "exp", claude: "claude" };

export function parseRoles(profileText) {
  const lines = profileText.split("\n");
  const start = lines.findIndex((line) => line.startsWith("| Role | Model | Run as |"));
  if (start < 0) throw new Error("no roles table");
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("|")) break;
    if (!/^\|\s*-/.test(line)) rows.push(line);
  }
  return rows.map((line) => {
    const [role, modelCell, runAs] = line.split(" | ").map((cell) => cell.replace(/^\| /, "").trim());
    const m = modelCell.match(/^(.+?), (\S+)(?: \((?:`([^`]+)`|recommended)\))?$/);
    if (!m) throw new Error(`cannot parse model cell: ${modelCell}`);
    const entry = { role, model: m[1], effort: m[2], runAs };
    if (m[3]) entry.alias = m[3];
    if (/^dynamic builder$/i.test(role)) entry.builder = "dynamic";
    if (/^mechanical builder$/i.test(role)) entry.builder = "mechanical";
    return entry;
  });
}

export function buildRoles(root) { // root: an edition's folder, editions/<edition>
  const catalog = JSON.parse(readFileSync(path.join(root, "profiles", "catalog.json"), "utf8"));
  const harness = catalog.harness || "codex";
  const profiles = {};
  for (const id of PROFILES) {
    profiles[id] = parseRoles(readFileSync(path.join(root, "profiles", `${id}.md`), "utf8"));
    const roles = profiles[id].map(({ role }) => role).sort();
    if (roles.join() !== "Dynamic builder,Mechanical builder,Planner,Reviewer,Root") {
      throw new Error(`${id}: expected one root, planner, reviewer and each builder`);
    }
  }
  return { schemaVersion: 1, package: "cheapGPT", version: catalog.packageVersion, edition: EDITION[harness], harness, profiles };
}

export function rolesText(root) {
  return JSON.stringify(buildRoles(root), null, 2) + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stale = 0;
  for (const edition of EDITIONS) {
    const rel = `editions/${edition}/profiles/roles.json`, file = path.join(ROOT, rel), text = rolesText(path.join(ROOT, "editions", edition));
    if (process.argv.includes("--check")) {
      let current = "";
      try { current = readFileSync(file, "utf8"); } catch {}
      if (current !== text) { process.stderr.write(`${rel} is out of date; run node tools/roles.mjs\n`); stale += 1; }
    } else {
      writeFileSync(file, text);
      process.stdout.write(`wrote ${rel}\n`);
    }
  }
  if (process.argv.includes("--check")) { if (stale) process.exit(1); process.stdout.write("roles.json OK (every edition)\n"); }
}
