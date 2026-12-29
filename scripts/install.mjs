#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function usage() {
  return "node scripts/install.mjs --role developer --harness copilot|claude --entry <absolute build/index.js> --launcher <absolute private launcher> [--check|--uninstall] [--org <org>] [--project-number <number>]";
}

export function parseArgs(argv, env = process.env) {
  const options = { env };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (
      arg === "--check" ||
      arg === "--uninstall" ||
      arg === "--allow-pending" ||
      arg === "--install"
    ) {
      options[
        arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
      ] = true;
      continue;
    }
    const value = argv[++index];
    if (!value) throw new Error(`missing value for ${arg}`);
    if (arg === "--role") options.role = value;
    else if (arg === "--harness") options.harness = value;
    else if (arg === "--entry") options.entry = value;
    else if (arg === "--launcher") options.launcher = value;
    else if (arg === "--org") options.org = value;
    else if (arg === "--project-number") options.projectNumber = value;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (options.help) return options;
  if (options.role !== "developer")
    throw new Error("--role developer is required");
  if (!["copilot", "claude"].includes(options.harness))
    throw new Error("--harness copilot|claude is required");
  if (!isAbsolute(options.entry ?? ""))
    throw new Error("--entry must be an absolute path");
  if (!isAbsolute(options.launcher ?? ""))
    throw new Error("--launcher must be an absolute path");
  if (options.check && options.uninstall)
    throw new Error("--check and --uninstall cannot be combined");
  if (
    options.projectNumber !== undefined &&
    !/^[1-9][0-9]*$/.test(options.projectNumber)
  ) {
    throw new Error("--project-number must be a positive integer");
  }
  return options;
}

export function serverEntry(options) {
  const env = {
    AGENT_BOARD_ROLE: "developer",
  };
  if (options.org?.trim()) env.AGENT_BOARD_ORG = options.org.trim();
  if (options.projectNumber)
    env.AGENT_BOARD_PROJECT_NUMBER = options.projectNumber;
  return {
    type: "stdio",
    command: options.launcher,
    args: [process.execPath, options.entry],
    env,
  };
}

function copilotFile(env) {
  const home = env.HOME || env.USERPROFILE;
  if (!home) throw new Error("HOME is required");
  const root = env.COPILOT_HOME || resolve(home, ".copilot");
  return resolve(root, "mcp-config.json");
}

function vscodeFile(env) {
  const home = env.HOME || env.USERPROFILE;
  if (!home) throw new Error("HOME is required");
  const root = env.XDG_CONFIG_HOME || resolve(home, ".config");
  return resolve(root, "Code", "User", "mcp.json");
}

function readConfig(path) {
  if (!existsSync(path)) return {};
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`cannot parse ${path}; fix the JSON and retry`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  for (const key of ["mcpServers", "servers"]) {
    if (
      value[key] !== undefined &&
      (!value[key] ||
        typeof value[key] !== "object" ||
        Array.isArray(value[key]))
    ) {
      throw new Error(`${path} ${key} must be an object`);
    }
  }
  return value;
}

function writeConfig(path, config) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temporary, path);
}

function claude(options, args) {
  // Use Claude's own default config location ($HOME/.claude.json). Setting
  // CLAUDE_CONFIG_DIR moves it to $HOME/.claude/.claude.json, which a normal
  // `claude` session never reads. An isolated --home already redirects HOME.
  const env = { ...options.env };
  const executable = env.CLAUDE_CLI || "claude";
  try {
    return execFileSync(executable, args, {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new Error(
        `claude CLI not found (${executable}); the Claude harness requires the 'claude' CLI on PATH`,
      );
    }
    throw error;
  }
}

function claudeEntry(options) {
  const result = claude(options, ["mcp", "get", "agent-board-developer"]);
  if (
    !/agent-board-developer/.test(result) ||
    !result.includes(options.entry)
  ) {
    throw new Error(
      "Claude did not return the expected agent-board-developer registration",
    );
  }
  return serverEntry(options);
}

function copilotTargets(options) {
  // VS Code reads `servers` from its own user mcp.json; native Copilot reads
  // `mcpServers` from ~/.copilot/mcp-config.json. Both are maintained.
  return [
    { path: copilotFile(options.env), key: "mcpServers" },
    { path: vscodeFile(options.env), key: "servers" },
  ];
}

function assertManagedEntry(options) {
  if (
    !options.allowPending &&
    (!existsSync(options.entry) || !statSync(options.entry).isFile())
  ) {
    throw new Error(`managed MCP entry does not exist: ${options.entry}`);
  }
  if (!existsSync(options.launcher) || !statSync(options.launcher).isFile()) {
    throw new Error(`private MCP launcher does not exist: ${options.launcher}`);
  }
}

export function install(options) {
  assertManagedEntry(options);
  const entry = serverEntry(options);
  if (options.harness === "claude") {
    let existing = "";
    try {
      existing = claude(options, ["mcp", "get", "agent-board-developer"]);
    } catch {
      existing = "";
    }
    if (/agent-board-developer/.test(existing)) {
      if (!existing.includes(options.entry)) {
        throw new Error(
          "agent-board-developer is already configured or locally modified; use the managed update procedure",
        );
      }
      return entry;
    }
    claude(options, [
      "mcp",
      "add-json",
      "--scope",
      "user",
      "agent-board-developer",
      JSON.stringify(entry),
    ]);
    return claudeEntry(options);
  }
  for (const { path, key } of copilotTargets(options)) {
    const config = readConfig(path);
    config[key] ??= {};
    const existing = config[key]["agent-board-developer"];
    if (existing !== undefined) {
      if (JSON.stringify(existing) !== JSON.stringify(entry)) {
        throw new Error(
          `agent-board-developer is already configured or locally modified in ${path}; use the managed update procedure`,
        );
      }
      continue;
    }
    config[key]["agent-board-developer"] = entry;
    writeConfig(path, config);
  }
  return entry;
}

export function check(options) {
  assertManagedEntry(options);
  if (options.harness === "claude") return claudeEntry(options);
  const entry = serverEntry(options);
  for (const { path, key } of copilotTargets(options)) {
    const actual = readConfig(path)[key]?.["agent-board-developer"];
    if (JSON.stringify(actual) !== JSON.stringify(entry)) {
      throw new Error(
        `agent-board-developer differs from its managed configuration in ${path}`,
      );
    }
  }
  return entry;
}

export function uninstall(options) {
  if (options.harness === "claude") {
    let existing = "";
    try {
      existing = claude(options, ["mcp", "get", "agent-board-developer"]);
    } catch {
      existing = "";
    }
    if (!/agent-board-developer/.test(existing)) {
      // Nothing registered: uninstall is already complete.
      return;
    }
    if (!existing.includes(options.entry)) {
      throw new Error(
        "agent-board-developer is already configured or locally modified; use the managed update procedure",
      );
    }
    claude(options, [
      "mcp",
      "remove",
      "--scope",
      "user",
      "agent-board-developer",
    ]);
    return;
  }
  const entry = serverEntry(options);
  for (const { path, key } of copilotTargets(options)) {
    const config = readConfig(path);
    const actual = config[key]?.["agent-board-developer"];
    if (actual === undefined) continue;
    if (JSON.stringify(actual) !== JSON.stringify(entry)) {
      throw new Error(
        `modified agent-board-developer configuration will not be removed in ${path}`,
      );
    }
    delete config[key]["agent-board-developer"];
    writeConfig(path, config);
  }
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env);
  if (options.help) {
    console.log(usage());
    return;
  }
  if (options.check) check(options);
  else if (options.uninstall) uninstall(options);
  else install(options);
  console.log(
    `ok role=developer harness=${options.harness} server=agent-board-developer`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    main();
  } catch (error) {
    console.error(
      `agent-board-mcp install: ${error instanceof Error ? error.message : "failed"}`,
    );
    process.exitCode = 1;
  }
}
