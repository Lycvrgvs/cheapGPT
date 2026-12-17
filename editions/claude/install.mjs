#!/usr/bin/env node
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cloopMessage, detectCloop } from "../../cloop-guard.mjs";

export const PACKAGE_VERSION = "1.11.1";
export const SCHEMA_VERSION = 1;
export const START_MARKER = "<!-- cheapgpt:managed:start -->";
export const END_MARKER = "<!-- cheapgpt:managed:end -->";
export const HOOK_TAG = "cheapgpt:";
export const HOOK_SCRIPT_NAME = "cheapgpt-turn.mjs";
export const TOOL_NAME = "cheapgpt.mjs"; // the engine the cheap profiles run, installed at .cheapgpt/ with flow.json and cards/
export const INSTRUCTION_FILE = "CLAUDE.md";
export const HOOK_MODE = "claude";
export const CODEX_PERMISSION = "Bash(codex exec:*)";
export const FUSION_HARNESSES = ["claude-fusion", "claude-exp"]; // fusion; claude-exp is its harness name before 1.11.1
export const isFusion = (catalog) => FUSION_HARNESSES.includes(catalog?.harness);
export const lf = (text) => String(text).replace(/\r\n?/g, "\n"); // profile text is LF whatever the checkout's line endings

const HERE = path.dirname(fileURLToPath(import.meta.url)); // this edition's installer folder: its hook and, by default, its profiles
const ROOT = path.resolve(HERE, "..", ".."); // the repository: the engine, its flow and its cards, shared by every edition
const PROFILE_ALIASES = {
  cheap: "cheap",
  "cheap-100": "cheap-100",
  cheap100: "cheap-100",
  "100": "cheap-100",
};

export class CheapgptError extends Error {
  constructor(message, code = "CHEAPGPT") {
    super(message);
    this.code = code;
  }
}

export function sha256(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function resolveProfileId(input) {
  if (!input) return null;
  const key = String(input).trim().toLowerCase();
  return PROFILE_ALIASES[key] || null;
}

export async function loadCatalog(sourceRoot = HERE) {
  const catalogPath = path.join(sourceRoot, "profiles", "catalog.json");
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  if (!catalog || !catalog.profiles) {
    throw new CheapgptError("profiles/catalog.json is missing profiles", "CATALOG");
  }
  return catalog;
}

export async function loadProfile(profileId, sourceRoot = HERE) {
  const catalog = await loadCatalog(sourceRoot);
  const meta = catalog.profiles[profileId];
  if (!meta) {
    throw new CheapgptError(
      `Unknown profile '${profileId}'. Use cheap or cheap-100 (ultracheap is a legacy profile of the codex edition: --edition codex).`,
      "PROFILE"
    );
  }
  const filePath = path.join(sourceRoot, "profiles", meta.file);
  const body = lf(await readFile(filePath, "utf8"));
  return {
    id: profileId,
    meta,
    body,
    sha256: sha256(body),
    path: filePath,
  };
}

export function buildManagedBlock(profileId, profileBody) {
  const body = String(profileBody).replace(/\s+$/, "");
  return [
    START_MARKER,
    "## CheapGPT Orchestration Policy",
    "",
    `Active profile: \`${profileId}\``,
    "",
    "This CheapGPT policy applies to every user turn in this repository and is addressed to the root agent; subagents follow only the instructions addressed to their role. Treat the active profile below as persistent orchestration policy for planning, implementation, testing, review, debugging, and completion. Do not silently substitute any model or reasoning effort the profile specifies for its roles. A preferred root configuration is advisory and must not block the already-running harness/system root. If the policy appears unavailable after context compaction or another harness transition, recover the current managed CheapGPT block before delegating or implementing.",
    "",
    body,
    "",
    END_MARKER,
    "",
  ].join("\n");
}

export function extractManagedRegion(source) {
  const text = source == null ? "" : String(source);
  const starts = [];
  const ends = [];
  for (let i = 0; i < text.length; ) {
    const found = text.indexOf(START_MARKER, i);
    if (found < 0) break;
    starts.push(found);
    i = found + START_MARKER.length;
  }
  for (let i = 0; i < text.length; ) {
    const found = text.indexOf(END_MARKER, i);
    if (found < 0) break;
    ends.push(found);
    i = found + END_MARKER.length;
  }
  if (starts.length === 0 && ends.length === 0) {
    return { kind: "absent", source: text };
  }
  if (starts.length !== 1 || ends.length !== 1) {
    return {
      kind: "malformed",
      reason:
        starts.length !== 1
          ? `expected exactly one start marker, found ${starts.length}`
          : `expected exactly one end marker, found ${ends.length}`,
      source: text,
    };
  }
  if (ends[0] < starts[0]) {
    return {
      kind: "malformed",
      reason: "end marker precedes start marker",
      source: text,
    };
  }
  let end = ends[0] + END_MARKER.length;
  if (text[end] === "\r") end += 1;
  if (text[end] === "\n") end += 1;
  return {
    kind: "ok",
    start: starts[0],
    end,
    block: text.slice(starts[0], end),
    source: text,
  };
}

export function extractProfileFromBlock(block, profileId) {
  const region = extractManagedRegion(block);
  if (region.kind !== "ok") return null;
  const inner = region.block
    .replace(START_MARKER, "")
    .replace(END_MARKER, "");
  const needle = "recover the current managed CheapGPT block before delegating or implementing.";
  const idx = inner.indexOf(needle);
  if (idx < 0) return inner.trim();
  return inner.slice(idx + needle.length).trim();
}

export function applyManagedBlock(source, block) {
  const region = extractManagedRegion(source);
  if (region.kind === "malformed") {
    throw new CheapgptError(
      `${INSTRUCTION_FILE} CheapGPT markers are malformed (${region.reason}). Refusing to guess. Fix or restore the file, then rerun.`,
      "MARKERS"
    );
  }
  const normalizedBlock = block.endsWith("\n") ? block : `${block}\n`;
  if (region.kind === "absent") {
    const preserved = String(source || "").replace(/\s+$/, "");
    return preserved ? `${preserved}\n\n${normalizedBlock}` : normalizedBlock;
  }
  const before = region.source.slice(0, region.start).replace(/\s+$/, "");
  const after = region.source.slice(region.end).replace(/^\s+/, "").replace(/\s+$/, "");
  const parts = [];
  if (before) parts.push(before);
  parts.push(normalizedBlock.replace(/\n+$/, ""));
  if (after) parts.push(after);
  return `${parts.join("\n\n")}\n`;
}

export function removeManagedBlock(source) {
  const region = extractManagedRegion(source);
  if (region.kind === "malformed") {
    throw new CheapgptError(
      `${INSTRUCTION_FILE} CheapGPT markers are malformed (${region.reason}). Refusing to uninstall.`,
      "MARKERS"
    );
  }
  if (region.kind === "absent") return String(source || "");
  const before = region.source.slice(0, region.start).replace(/\s+$/, "");
  const after = region.source.slice(region.end).replace(/^\s+/, "").replace(/\s+$/, "");
  if (!before && !after) return "";
  if (before && after) return `${before}\n\n${after}\n`;
  return `${before || after}\n`;
}

function projectPaths(projectRoot) {
  return {
    root: projectRoot,
    agents: path.join(projectRoot, INSTRUCTION_FILE), // instruction file (CLAUDE.md); property name kept for a minimal diff
    stateDir: path.join(projectRoot, ".cheapgpt"),
    tool: path.join(projectRoot, ".cheapgpt", TOOL_NAME),
    state: path.join(projectRoot, ".cheapgpt", "state.json"),
    claudeDir: path.join(projectRoot, ".claude"),
    hooksDir: path.join(projectRoot, ".claude", "hooks"),
    hooksJson: path.join(projectRoot, ".claude", "settings.json"), // Claude Code settings file holding the hooks key
    hookScript: path.join(projectRoot, ".claude", "hooks", HOOK_SCRIPT_NAME),
  };
}

async function readTextIfExists(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

async function atomicWrite(filePath, contents) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  await writeFile(tmp, contents, "utf8");
  try {
    await rename(tmp, filePath);
  } catch {
    await rm(filePath, { force: true });
    await rename(tmp, filePath);
  }
}

// Import in this process so the hook receives the original stdin.
function hookCommand() {
  const code = [
    'const path = require(`node:path`), fs = require(`node:fs`)',
    'let root = process.env.CLAUDE_PROJECT_DIR || process.cwd()',
    'while (!fs.existsSync(path.join(root, `.cheapgpt`, `state.json`))) {',
    '  if (root === path.dirname(root)) throw Error(`CheapGPT project not found`)',
    '  root = path.dirname(root)',
    '}',
    'const CLAUDE_PROJECT_DIR = root; const script = `${CLAUDE_PROJECT_DIR}/.claude/hooks/' + HOOK_SCRIPT_NAME + '`',
    'import(require(`node:url`).pathToFileURL(script).href)',
  ].join("; ");
  return "node -e '" + code + "'";
}

function isCheapgptHookHandler(handler) {
  return [HOOK_TAG + "heartbeat", HOOK_TAG + "recovery"].includes(handler?.statusMessage)
    || [handler?.command, handler?.commandWindows].some(
      (command) => typeof command === "string" && command === hookCommand()
    );
}

function cheapgptHookHandler(kind) {
  return { type: "command", command: hookCommand(), statusMessage: `${HOOK_TAG}${kind}`, timeout: 15 };
}

export function mergeCheapgptHooks(existingJson, enabled) {
  let parsed;
  if (existingJson == null || existingJson.trim() === "") {
    parsed = { hooks: {} };
  } else {
    try {
      parsed = JSON.parse(existingJson);
    } catch {
      throw new CheapgptError(
        "Existing .claude/settings.json is not valid JSON. Refusing to rewrite unrelated hooks.",
        "HOOKS"
      );
    }
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CheapgptError("Existing .claude/settings.json is not an object.", "HOOKS");
  }
  if (!Object.hasOwn(parsed, "hooks")) parsed.hooks = {};
  if (!parsed.hooks || typeof parsed.hooks !== "object" || Array.isArray(parsed.hooks)) {
    throw new CheapgptError("Malformed hooks object.", "HOOKS");
  }

  const strip = (eventName) => {
    const groups = parsed.hooks[eventName];
    if (!Object.hasOwn(parsed.hooks, eventName)) return;
    if (!Array.isArray(groups)) throw new CheapgptError("Malformed hook groups.", "HOOKS");
    const kept = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks) || group.hooks.some((h) => !h || typeof h !== "object" || Array.isArray(h))) {
        throw new CheapgptError(
          `Refusing to rewrite malformed ${eventName} hook group.`,
          "HOOKS"
        );
      }
      const handlers = Array.isArray(group.hooks) ? group.hooks : [];
      const remaining = handlers.filter((handler) => !isCheapgptHookHandler(handler));
      const removedCheapgpt = remaining.length !== handlers.length;
      if (!removedCheapgpt) {
        kept.push(group);
        continue;
      }
      if (remaining.length > 0) {
        kept.push({ ...group, hooks: remaining });
      }
    }
    if (kept.length) parsed.hooks[eventName] = kept;
    else delete parsed.hooks[eventName];
  };

  strip("UserPromptSubmit");
  strip("SessionStart");

  if (enabled) {
    const promptGroups = Array.isArray(parsed.hooks.UserPromptSubmit)
      ? parsed.hooks.UserPromptSubmit
      : [];
    promptGroups.push({
      hooks: [cheapgptHookHandler("heartbeat")],
    });
    parsed.hooks.UserPromptSubmit = promptGroups;

    const startGroups = Array.isArray(parsed.hooks.SessionStart)
      ? parsed.hooks.SessionStart
      : [];
    startGroups.push({
      matcher: "compact",
      hooks: [cheapgptHookHandler("recovery")],
    });
    parsed.hooks.SessionStart = startGroups;
  }

  return `${JSON.stringify(parsed, null, 2)}\n`;
}

export function mergeCodexPermission(settingsText, enabled) {
  const parsed = settingsText && settingsText.trim() ? JSON.parse(settingsText) : {};
  if (!parsed.permissions || typeof parsed.permissions !== "object") parsed.permissions = {};
  const allow = Array.isArray(parsed.permissions.allow) ? parsed.permissions.allow.filter((x) => x !== CODEX_PERMISSION) : [];
  if (enabled) allow.push(CODEX_PERMISSION);
  if (allow.length) parsed.permissions.allow = allow; else delete parsed.permissions.allow;
  if (!Object.keys(parsed.permissions).length) delete parsed.permissions;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}
export function hasCodexPermission(settingsText) {
  try { return (JSON.parse(settingsText)?.permissions?.allow || []).includes(CODEX_PERMISSION); } catch { return false; }
}

export function cheapgptHookCount(hooksJson) {
  if (hooksJson == null) return { heartbeat: 0, recovery: 0 };
  let parsed;
  try {
    parsed = JSON.parse(hooksJson);
  } catch {
    return { heartbeat: 0, recovery: 0, malformed: true };
  }
  const counts = { heartbeat: 0, recovery: 0 };
  const hooks = parsed?.hooks;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      (hooks !== undefined && (!hooks || typeof hooks !== "object" || Array.isArray(hooks)))) {
    return { ...counts, malformed: true };
  }
  for (const [event, groups] of Object.entries(hooks || {})) {
    if (!Array.isArray(groups)) return { ...counts, malformed: true };
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) return { ...counts, malformed: true };
      for (const handler of group.hooks) {
        if (!handler || typeof handler !== "object" || Array.isArray(handler)) {
          return { ...counts, malformed: true };
        }
        if (!isCheapgptHookHandler(handler)) continue;
        const kind = event === "UserPromptSubmit" ? "heartbeat" : "recovery";
        counts[kind]++;
        const matcher = event === "SessionStart" ? "compact" : undefined;
        if (!["UserPromptSubmit", "SessionStart"].includes(event) ||
            group.matcher !== matcher || !isDeepStrictEqual(handler, cheapgptHookHandler(kind))) {
          counts.invalid = true;
        }
      }
    }
  }
  if (parsed.disableAllHooks === true && (counts.heartbeat || counts.recovery)) counts.invalid = true;
  return counts;
}

async function engineFiles(root) { // the engine's files, relative to .cheapgpt/: the engine, its flow and its cards
  const dir = path.join(root, "cards");
  const cards = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".md")).sort().map((f) => `cards/${f}`) : [];
  return [TOOL_NAME, "flow.json", ...cards];
}

async function engineSnapshots(paths) {
  const names = new Set([...(await engineFiles(ROOT)), ...(await engineFiles(paths.stateDir))]);
  return Promise.all([...names].map(async (f) => snapshotFile(path.join(paths.stateDir, f), await readTextIfExists(path.join(paths.stateDir, f)))));
}

async function installEngine(paths) {
  await rm(path.join(paths.stateDir, "cards"), { recursive: true, force: true });
  await mkdir(path.join(paths.stateDir, "cards"), { recursive: true });
  for (const f of await engineFiles(ROOT)) await copyFile(path.join(ROOT, f), path.join(paths.stateDir, f));
}

async function removeEngine(paths) {
  for (const f of [TOOL_NAME, "flow.json"]) await rm(path.join(paths.stateDir, f), { force: true });
  await rm(path.join(paths.stateDir, "cards"), { recursive: true, force: true });
}

function snapshotFile(filePath, contents) {
  return { filePath, existed: contents != null, contents };
}

async function restoreSnapshots(snapshots) {
  for (const snap of snapshots) {
    if (!snap.existed) {
      await rm(snap.filePath, { force: true });
    } else {
      await atomicWrite(snap.filePath, snap.contents);
    }
  }
}

async function maybeFail(stage) {
  if (process.env.CHEAPGPT_FAIL_AFTER === stage) {
    throw new CheapgptError(`induced failure after ${stage}`, "INDUCED");
  }
}

// The edition an existing state belongs to: state.edition from 1.11.1, before that inferred (exp is now fusion).
export function stateEdition(state) {
  if (!state) return null;
  if (state.edition) return state.edition === "exp" ? "fusion" : state.edition;
  return state.codexPermission ? "fusion" : "claude";
}

function buildState({
  profile,
  managedBlock,
  hookMode,
  created,
  previous,
  edition,
}) {
  const now = new Date().toISOString();
  // An install from before 1.11.1 has no edition field; a Claude Code one with the codex permission was exp.
  const migratedFrom = previous?.migratedFrom ||
    (previous && !previous.edition && previous.codexPermission && edition === "fusion"
      ? { edition: "exp", packageVersion: previous.packageVersion || null, at: now }
      : undefined);
  return {
    schemaVersion: SCHEMA_VERSION,
    packageVersion: PACKAGE_VERSION,
    edition,
    ...(migratedFrom ? { migratedFrom } : {}),
    profile: profile.id,
    root: profile.meta.root,
    planner: profile.meta.planner,
    reviewer: profile.meta.reviewer,
    planningMode: profile.meta.planningMode,
    implementationMode: profile.meta.implementationMode,
    installedAt: previous?.installedAt || now,
    updatedAt: now,
    instructionFile: INSTRUCTION_FILE,
    managedBlockSha256: sha256(managedBlock),
    profileSha256: profile.sha256,
    hookMode,
    hookFiles: hookMode === HOOK_MODE ? [`.claude/hooks/${HOOK_SCRIPT_NAME}`] : [],
    created: {
      agents: Boolean(created?.agents),
      hooksJson: Boolean(created?.hooksJson),
      hookScript: Boolean(created?.hookScript),
      stateDir: Boolean(created?.stateDir),
      claudeDir: Boolean(created?.claudeDir),
    },
    codexPermission: Boolean(created?.codexPermission),
  };
}

async function readState(paths) {
  const raw = await readTextIfExists(paths.state);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw new CheapgptError(
      ".cheapgpt/state.json exists but is not valid JSON. Use --force only after reviewing the file.",
      "STATE"
    );
  }
}

function managedBlockModified(state, currentBlock) {
  if (!state || !currentBlock) return false;
  return sha256(currentBlock) !== state.managedBlockSha256;
}

export function parseArgs(argv) {
  const args = {
    command: null,
    project: process.cwd(),
    profile: null,
    dryRun: false,
    force: false,
    json: false,
    hooks: true,
    hooksExplicit: false,
    help: false,
  };
  const rest = argv.slice(2);
  if (rest.length === 0 || rest[0] === "-h" || rest[0] === "--help") {
    args.command = "help";
    args.help = true;
    return args;
  }
  const first = rest[0];
  if (first.startsWith("-")) {
    throw new CheapgptError(
      "Missing command. Use install, update, doctor, or uninstall.",
      "USAGE"
    );
  }
  args.command = first;
  for (let i = 1; i < rest.length; i += 1) {
    const token = rest[i];
    const next = () => {
      const value = rest[i + 1];
      if (value == null || value.startsWith("-")) {
        throw new CheapgptError(`Missing value for ${token}`, "USAGE");
      }
      i += 1;
      return value;
    };
    if (token === "--project") args.project = path.resolve(next());
    else if (token.startsWith("--project=")) args.project = path.resolve(token.slice(10));
    else if (token === "--profile") args.profile = next();
    else if (token.startsWith("--profile=")) args.profile = token.slice(10);
    else if (token === "--dry-run") args.dryRun = true;
    else if (token === "--force") args.force = true;
    else if (token === "--json") args.json = true;
    else if (token === "--hooks" || token === "--turn-reminder") {
      args.hooks = true;
      args.hooksExplicit = true;
    } else if (token === "--no-hooks" || token === "--no-turn-reminder") {
      args.hooks = false;
      args.hooksExplicit = true;
    }
    else if (token === "--global") {
      throw new CheapgptError(
        "CheapGPT refuses --global. It is project-local only and writes that project's CLAUDE.md and .claude/, never ~/.claude.",
        "USAGE"
      );
    } else if (token === "-h" || token === "--help") {
      args.help = true;
      args.command = "help";
    } else {
      throw new CheapgptError(`Unknown option ${token}`, "USAGE");
    }
  }
  return args;
}

export function helpText(catalog = null, editionsHelp = "") {
  const edition = catalog?.edition || "claude";
  const profiles = catalog
    ? Object.values(catalog.profiles).map((p) => `  ${p.id.padEnd(12)} ${p.account}, ${p.difficulty}  root=${p.root} planner=${p.planner} reviewer=${p.reviewer}`).join("\n")
    : "  cheap, cheap-100";
  return `CheapGPT ${PACKAGE_VERSION} — project-local Claude Code orchestration installer (${edition} edition)

${editionsHelp}CheapGPT never installs globally. It only mutates the target --project directory:
  CLAUDE.md
  .cheapgpt/state.json
  .cheapgpt/ (engine, flow, cards)
  .claude/settings.json (hooks key${isFusion(catalog) ? "; fusion: the Bash(codex exec:*) permission" : ""})
  .claude/hooks/cheapgpt-turn.mjs

Every repository needs its own install. Installing in one project does not affect others.

Usage:
  node install.mjs install --project . --edition ${edition} --profile <id>
  node install.mjs update --project . [--profile <id>]      (also upgrades an exp install to fusion in place)
  node install.mjs doctor --project .
  node install.mjs uninstall --project .

Profiles (${edition} edition; the root is a recommendation, the session you run is the root):
${profiles}

Options:
  --project <dir>     Target repository (default: cwd)
  --profile <id>      Required for install; optional for update
  --dry-run           Validate and report without writing
  --force             Overwrite a manually edited CheapGPT block
  --json              Machine-readable output
  --no-hooks          Skip Claude Code heartbeat/recovery hooks
  --hooks             Install hooks (default)

Do not copy-paste profile text into CLAUDE.md. Always run this script.
`;
}

async function inspectProject(paths) {
  const agents = await readTextIfExists(paths.agents);
  const state = await readState(paths);
  const hooksJson = await readTextIfExists(paths.hooksJson);
  const region = extractManagedRegion(agents || "");
  return {
    agents,
    state,
    hooksJson,
    region,
    hasAgents: agents != null,
    hasState: state != null,
    hasHooksJson: hooksJson != null,
    hasClaudeDir: existsSync(paths.claudeDir),
    hasStateDir: existsSync(paths.stateDir),
    hasHookScript: existsSync(paths.hookScript),
  };
}

function requireUnmodified(inspect, force, action) {
  if (inspect.region.kind === "malformed") {
    throw new CheapgptError(
      `${INSTRUCTION_FILE} CheapGPT markers are malformed (${inspect.region.reason}). ${action} refused.`,
      "MARKERS"
    );
  }
  if (
    inspect.state &&
    inspect.region.kind === "ok" &&
    managedBlockModified(inspect.state, inspect.region.block) &&
    !force
  ) {
    throw new CheapgptError(
      `CheapGPT managed block in ${INSTRUCTION_FILE} was modified by hand. ${action} refused. Review the block, then rerun with --force.`,
      "MODIFIED"
    );
  }
}

async function writeInstallation({
  paths,
  inspect,
  profile,
  hookMode,
  dryRun,
  sourceRoot = HERE,
}) {
  const catalog = await loadCatalog(sourceRoot);
  const managedBlock = buildManagedBlock(profile.id, profile.body);
  const nextAgents = applyManagedBlock(inspect.agents || "", managedBlock);
  const created = {
    agents: !inspect.hasAgents,
    hooksJson: hookMode === HOOK_MODE && !inspect.hasHooksJson,
    hookScript: hookMode === HOOK_MODE && !inspect.hasHookScript,
    stateDir: !inspect.hasStateDir,
    claudeDir: (hookMode === HOOK_MODE || true) && !inspect.hasClaudeDir,
  };
  const nextState = buildState({
    profile,
    managedBlock,
    hookMode,
    created: {
      agents: inspect.state?.created?.agents || created.agents,
      hooksJson: hookMode === HOOK_MODE && (inspect.state?.created?.hooksJson || created.hooksJson),
      hookScript: hookMode === HOOK_MODE && (inspect.state?.created?.hookScript || created.hookScript),
      stateDir: inspect.state?.created?.stateDir || created.stateDir,
      claudeDir: inspect.state?.created?.claudeDir || created.claudeDir,
      codexPermission: isFusion(catalog),
    },
    previous: inspect.state,
    edition: catalog.edition || (isFusion(catalog) ? "fusion" : "claude"),
  });
  let nextHooksJson =
    hookMode === HOOK_MODE
      ? mergeCheapgptHooks(inspect.hooksJson, true)
      : inspect.hasHooksJson
        ? mergeCheapgptHooks(inspect.hooksJson, false)
        : null;
  if (isFusion(catalog)) {
    nextHooksJson = mergeCodexPermission(nextHooksJson == null ? "" : nextHooksJson, true);
  }
  const hookSource = path.join(HERE, "hooks", HOOK_SCRIPT_NAME);

  const planned = {
    edition: nextState.edition,
    ...(nextState.migratedFrom && !inspect.state?.migratedFrom ? { migrating: `${nextState.migratedFrom.edition} -> ${nextState.edition} (state, profile, settings and records kept)` } : {}),
    profile: profile.id,
    instructionFile: INSTRUCTION_FILE,
    hookMode,
    managedBlockSha256: nextState.managedBlockSha256,
    writes: [INSTRUCTION_FILE, ".cheapgpt/state.json", `.cheapgpt/${TOOL_NAME}`, ".cheapgpt/flow.json", ".cheapgpt/cards/"],
  };
  if (hookMode === HOOK_MODE) {
    planned.writes.push(".claude/settings.json", `.claude/hooks/${HOOK_SCRIPT_NAME}`);
  } else if (inspect.hasHooksJson || inspect.hasHookScript || isFusion(catalog)) {
    planned.writes.push(".claude/settings.json");
    if (inspect.hasHookScript) planned.removes = [`.claude/hooks/${HOOK_SCRIPT_NAME}`];
  }

  if (dryRun) {
    return { dryRun: true, ...planned };
  }

  const snapshots = [
    snapshotFile(paths.agents, inspect.agents),
    ...(await engineSnapshots(paths)),
    snapshotFile(paths.state, inspect.hasState ? JSON.stringify(inspect.state, null, 2) + "\n" : null),
    snapshotFile(paths.hooksJson, inspect.hooksJson),
    snapshotFile(
      paths.hookScript,
      inspect.hasHookScript ? await readTextIfExists(paths.hookScript) : null
    ),
  ];

  try {
    await atomicWrite(paths.agents, nextAgents);
    await maybeFail("agents");
    if (hookMode === HOOK_MODE) {
      await mkdir(paths.hooksDir, { recursive: true });
      await copyFile(hookSource, paths.hookScript);
      await maybeFail("hooks");
    }
    if (nextHooksJson != null) {
      await atomicWrite(paths.hooksJson, nextHooksJson);
    }
    if (hookMode !== HOOK_MODE && inspect.hasHookScript) {
      await rm(paths.hookScript, { force: true });
    }
    await mkdir(paths.stateDir, { recursive: true });
    await installEngine(paths);
    await maybeFail("state");
    await atomicWrite(paths.state, `${JSON.stringify(nextState, null, 2)}\n`);
  } catch (err) {
    await restoreSnapshots(snapshots);
    throw err;
  }

  return { dryRun: false, ...planned, state: nextState };
}

async function refuseCloop(projectRoot, profileId, sourceRoot) {
  const found = await detectCloop(projectRoot);
  if (found.length) {
    const catalog = await loadCatalog(sourceRoot);
    throw new CheapgptError(cloopMessage(found, catalog.harness, profileId), "CLOOP");
  }
}

async function cmdInstall(args, sourceRoot = HERE) {
  const profileId = resolveProfileId(args.profile);
  if (!profileId) {
    throw new CheapgptError(
      "install requires --profile cheap|cheap-100",
      "USAGE"
    );
  }
  const paths = projectPaths(args.project);
  const inspect = await inspectProject(paths);
  await refuseCloop(paths.root, profileId, sourceRoot);
  requireUnmodified(inspect, args.force, "install");
  const profile = await loadProfile(profileId, sourceRoot);
  const hookMode = args.hooks ? HOOK_MODE : "none";
  return writeInstallation({
    paths,
    inspect,
    profile,
    hookMode,
    dryRun: args.dryRun,
    sourceRoot,
  });
}

async function cmdUpdate(args, sourceRoot = HERE) {
  const paths = projectPaths(args.project);
  const inspect = await inspectProject(paths);
  if (!inspect.state && inspect.region.kind === "absent") {
    throw new CheapgptError(
      "No CheapGPT installation found. Run install --profile <id> first.",
      "MISSING"
    );
  }
  await refuseCloop(paths.root, resolveProfileId(args.profile) || resolveProfileId(inspect.state?.profile), sourceRoot);
  requireUnmodified(inspect, args.force, "update");
  const profileId = resolveProfileId(args.profile) || resolveProfileId(inspect.state?.profile);
  if (!resolveProfileId(profileId)) {
    throw new CheapgptError(
      "update needs --profile because existing state has no recognized profile.",
      "USAGE"
    );
  }
  const profile = await loadProfile(resolveProfileId(profileId), sourceRoot);
  let hookMode = inspect.state?.hookMode === "none" ? "none" : HOOK_MODE;
  if (args.hooksExplicit) hookMode = args.hooks ? HOOK_MODE : "none";
  return writeInstallation({
    paths,
    inspect,
    profile,
    hookMode,
    dryRun: args.dryRun,
    sourceRoot,
  });
}

async function cmdUninstall(args) {
  const paths = projectPaths(args.project);
  const inspect = await inspectProject(paths);
  if (!inspect.state && inspect.region.kind === "absent" && !inspect.hasHookScript) {
    throw new CheapgptError("No CheapGPT installation found.", "MISSING");
  }
  requireUnmodified(inspect, args.force, "uninstall");

  const nextAgents =
    inspect.agents == null ? null : removeManagedBlock(inspect.agents);
  let nextHooksJson = inspect.hasHooksJson
    ? mergeCheapgptHooks(inspect.hooksJson, false)
    : null;
  if (inspect.state?.codexPermission && nextHooksJson != null) {
    nextHooksJson = mergeCodexPermission(nextHooksJson, false);
  }

  const planned = {
    removes: [".cheapgpt/state.json", `.cheapgpt/${TOOL_NAME}`, ".cheapgpt/flow.json", ".cheapgpt/cards/"],
    writes: [],
  };
  if (inspect.hasAgents) planned.writes.push(INSTRUCTION_FILE);
  if (inspect.hasHookScript) planned.removes.push(`.claude/hooks/${HOOK_SCRIPT_NAME}`);
  if (inspect.hasHooksJson || inspect.state?.codexPermission) planned.writes.push(".claude/settings.json");

  if (args.dryRun) {
    return { dryRun: true, action: "uninstall", ...planned };
  }

  const snapshots = [
    snapshotFile(paths.agents, inspect.agents),
    ...(await engineSnapshots(paths)),
    snapshotFile(paths.state, inspect.hasState ? JSON.stringify(inspect.state, null, 2) + "\n" : null),
    snapshotFile(paths.hooksJson, inspect.hooksJson),
    snapshotFile(
      paths.hookScript,
      inspect.hasHookScript ? await readTextIfExists(paths.hookScript) : null
    ),
  ];

  try {
    if (nextAgents == null || nextAgents.trim() === "") {
      if (inspect.hasAgents) await rm(paths.agents, { force: true });
    } else {
      await atomicWrite(paths.agents, nextAgents);
    }
    await maybeFail("agents");
    if (inspect.hasHookScript) await rm(paths.hookScript, { force: true });
    if (nextHooksJson != null) {
      const parsed = JSON.parse(nextHooksJson);
      const empty =
        (Object.keys(parsed).length === 0 || (Object.keys(parsed).length === 1 && parsed.hooks && Object.keys(parsed.hooks).length === 0)) &&
        inspect.state?.created?.hooksJson;
      if (empty) await rm(paths.hooksJson, { force: true });
      else await atomicWrite(paths.hooksJson, nextHooksJson);
    }
    await maybeFail("state");
    await removeEngine(paths);
    await rm(paths.state, { force: true });
    if (existsSync(paths.stateDir)) {
      try {
        await rmdir(paths.stateDir); // only when empty: user files such as .cheapgpt/report-sink.json stay
      } catch {
        /* keep dir if not empty */
      }
    }
  } catch (err) {
    await restoreSnapshots(snapshots);
    throw err;
  }

  return { dryRun: false, action: "uninstall", ...planned };
}

export async function doctorProject(projectRoot, sourceRoot = HERE) {
  const paths = projectPaths(projectRoot);
  const inspect = await inspectProject(paths);
  const catalog = await loadCatalog(sourceRoot);
  const issues = [];
  const warnings = [];

  if (!inspect.hasState) issues.push("missing .cheapgpt/state.json");
  let state = inspect.state;
  if (state) {
    if (state.schemaVersion !== SCHEMA_VERSION) {
      issues.push(`state schemaVersion ${state.schemaVersion} != ${SCHEMA_VERSION}`);
    }
    if (state.packageVersion && state.packageVersion !== PACKAGE_VERSION) {
      warnings.push(
        `installed packageVersion ${state.packageVersion} != ${PACKAGE_VERSION}; run update`
      );
    }
    if (!resolveProfileId(state.profile)) issues.push(`unrecognized profile '${state.profile}'`);
    if (state.instructionFile !== INSTRUCTION_FILE) {
      issues.push(`instructionFile ${state.instructionFile} is not ${INSTRUCTION_FILE}`);
    }
  }
  if (!inspect.hasAgents) issues.push(`missing ${INSTRUCTION_FILE}`);
  if (inspect.region.kind === "absent") issues.push(`no CheapGPT managed block in ${INSTRUCTION_FILE}`);
  if (inspect.region.kind === "malformed") issues.push(`malformed markers: ${inspect.region.reason}`);
  if (inspect.region.kind === "ok" && state) {
    if (managedBlockModified(state, inspect.region.block)) {
      issues.push("managed block hash does not match state.json");
    }
    const expectedProfile = state.profile && resolveProfileId(state.profile);
    if (expectedProfile) {
      try {
        const profile = await loadProfile(expectedProfile, sourceRoot);
        const expected = buildManagedBlock(profile.id, profile.body);
        if (inspect.region.block.replace(/\s+$/, "") !== expected.replace(/\s+$/, "")) {
          warnings.push("installed block does not match current CheapGPT profile sources; run update");
        }
      } catch {
        warnings.push("could not load current profile sources for comparison");
      }
    }
  }

  const agentsMd = await readTextIfExists(path.join(projectRoot, "AGENTS.md"));
  if (inspect.agents && inspect.agents.includes("@AGENTS.md") && agentsMd && agentsMd.includes(START_MARKER)) {
    warnings.push("CLAUDE.md imports an AGENTS.md that holds a CheapGPT block; both policies would load");
  }

  if (state) {
    const expected = await engineFiles(ROOT);
    for (const f of expected) {
      const installed = await readTextIfExists(path.join(paths.stateDir, f));
      if (installed == null) { issues.push(`missing .cheapgpt/${f}`); continue; }
      try {
        if (sha256(installed) !== sha256(await readFile(path.join(ROOT, f), "utf8"))) warnings.push(`installed .cheapgpt/${f} does not match current sources; run update`);
      } catch {
        warnings.push(`could not compare .cheapgpt/${f} to current sources`);
      }
    }
    for (const f of await engineFiles(paths.stateDir)) if (!expected.includes(f)) warnings.push(`.cheapgpt/${f} is not in current sources; run update`);
  }

  const hookCounts = cheapgptHookCount(inspect.hooksJson);
  if (hookCounts.malformed) issues.push(".claude/settings.json is malformed");
  if (hookCounts.invalid) issues.push("CheapGPT hook command or configuration differs from expected settings; run update");
  if (state?.hookMode === HOOK_MODE) {
    if (!inspect.hasHookScript) issues.push("missing .claude/hooks/cheapgpt-turn.mjs");
    if (hookCounts.heartbeat !== 1) {
      issues.push(`expected exactly one CheapGPT UserPromptSubmit heartbeat hook, found ${hookCounts.heartbeat}`);
    }
    if (hookCounts.recovery !== 1) {
      issues.push(`expected exactly one CheapGPT SessionStart compact recovery hook, found ${hookCounts.recovery}`);
    }
    try {
      const expectedHook = await readFile(path.join(HERE, "hooks", HOOK_SCRIPT_NAME));
      const installedHook = inspect.hasHookScript ? await readFile(paths.hookScript) : null;
      if (installedHook != null && !installedHook.equals(expectedHook)) {
        warnings.push("installed CheapGPT hook script does not match current sources; run update");
      }
    } catch {
      issues.push("could not compare CheapGPT hook script to current sources");
    }
    warnings.push(
      "Claude Code runs project hooks only after you accept the workspace trust dialog; review them with /hooks. CLAUDE.md remains authoritative if hooks are skipped"
    );
  } else if (state?.hookMode === "none") {
    if (hookCounts.heartbeat || hookCounts.recovery) {
      issues.push("hookMode is none but CheapGPT hook entries still exist");
    }
  }

  const edition = catalog.edition || (isFusion(catalog) ? "fusion" : "claude");
  if (state && stateEdition(state) !== edition) {
    issues.push(`installed edition ${stateEdition(state)} does not match the ${edition} sources; run uninstall, then install --edition ${edition}`);
  }
  if (state && !state.edition) warnings.push(`state predates the ${edition} edition name; run update to record it (nothing else changes)`);
  if (isFusion(catalog)) {
    if (agentsMd && agentsMd.includes(START_MARKER)) {
      issues.push("AGENTS.md holds a CheapGPT block; Codex implementer sessions would load it as their own policy — remove it from AGENTS.md");
    }
    if (spawnSync("codex", ["--version"]).status !== 0) {
      warnings.push("codex CLI not found on PATH; fusion builders cannot run");
    }
    if (!hasCodexPermission(inspect.hooksJson)) {
      issues.push(`missing ${CODEX_PERMISSION} permission in .claude/settings.json`);
    }
  }

  return {
    ok: issues.length === 0,
    project: projectRoot,
    edition,
    profile: state?.profile || null,
    hookMode: state?.hookMode || null,
    issues,
    warnings,
  };
}

async function cmdDoctor(args, sourceRoot = HERE) {
  return doctorProject(args.project, sourceRoot);
}

export async function run(argv, options = {}) {
  const sourceRoot = options.sourceRoot || HERE;
  const args = parseArgs(argv);
  args.project = path.resolve(args.project);
  if (args.help || args.command === "help") {
    let catalog = null;
    try { catalog = await loadCatalog(sourceRoot); } catch {}
    return { ok: true, help: helpText(catalog, options.editionsHelp || "") };
  }
  const commands = {
    install: cmdInstall,
    update: cmdUpdate,
    uninstall: cmdUninstall,
    doctor: cmdDoctor,
  };
  const fn = commands[args.command];
  if (!fn) {
    throw new CheapgptError(
      `Unknown command '${args.command}'. Use install, update, doctor, or uninstall.`,
      "USAGE"
    );
  }
  const result = await fn(args, sourceRoot);
  return { ok: true, command: args.command, ...result };
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href;
  } catch {
    return false;
  }
}

export async function cli(argv = process.argv, options = {}) { // the command line: run, then print the result
  try {
    const result = await run(argv, options);
    if (result.help) {
      process.stdout.write(result.help);
      return;
    }
    const jsonMode = argv.includes("--json");
    const installing = !result.dryRun && ["install","update"].includes(result.command);
    const health = installing ? await doctorProject(path.resolve(parseArgs(argv).project), options.sourceRoot || HERE)
      : result.command === "doctor" ? result : null;
    if (installing) result.doctor = health;
    if (health && !health.ok) process.exitCode = 1;
    if (health?.ok && health.hookMode && health.hookMode !== "none") {
      const {randomBytes} = await import("node:crypto");
      result.resumeCheck = "node .cheapgpt/cheapgpt.mjs hook-check --after " + new Date().toISOString();
      result.hookCheck = "cheapGPT check " + randomBytes(6).toString("hex");
    }
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.command === "doctor") {
      if (result.ok) process.stdout.write("CheapGPT doctor: ok\n");
      else process.stdout.write("CheapGPT doctor: FAILED\n");
      if (result.edition) process.stdout.write(`edition: ${result.edition}\n`);
      if (result.profile) process.stdout.write(`profile: ${result.profile}\n`);
      if (result.hookMode) process.stdout.write(`hookMode: ${result.hookMode}\n`);
      for (const issue of result.issues || []) process.stdout.write(`issue: ${issue}\n`);
      for (const warning of result.warnings || []) process.stdout.write(`warning: ${warning}\n`);
      if (!result.ok) process.exitCode = 1;
    } else if (result.dryRun) {
      process.stdout.write(`CheapGPT ${result.command || "plan"} dry-run: no files written\n`);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`CheapGPT ${result.command} complete (${result.edition ? result.edition + " edition, " : ""}${result.profile || result.action || "ok"})\n`);
      if (result.migrating) process.stdout.write(`migrated: ${result.migrating}\n`);
      if (installing) {
        console.log("CheapGPT doctor: " + (health.ok ? "ok" : "FAILED"));
        for (const issue of health.issues || []) console.log("issue: " + issue);
        for (const warning of health.warnings || []) console.log("warning: " + warning);
      }
    }
    if (!jsonMode && result.hookCheck) {
      console.log("Hooks configured on disk. Live activation needs a message in the intended session.");
      console.log("Claude Code: trust this project, review /hooks and check .claude/settings.json.");
      console.log("Close and reopen the same conversation in this project. Review and approve the expected cheapGPT hooks, then tell the agent you are back.");
      console.log("Agent: match the new message against the prompt returned by this command before continuing automatically:");
      console.log(result.resumeCheck);
      console.log("Fallback only if unconfirmed: send this line by itself:");
      console.log(result.hookCheck);
      console.log("Expect Hook confirmed with the same code. A previous timestamp alone is insufficient.");
    }
    if (result.command === "doctor" && result.ok === false) process.exitCode = 1;
  } catch (err) {
    const jsonMode = argv.includes("--json");
    if (jsonMode) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: err.message, code: err.code || "CHEAPGPT" }, null, 2)}\n`
      );
    } else {
      process.stderr.write(`cheapgpt: ${err.message}\n`);
    }
    process.exitCode = 1;
  }
}

if (isDirectRun()) {
  await cli();
}
