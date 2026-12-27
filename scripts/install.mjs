#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const buildEntry = resolve(root, "build/index.js");
const defaultMcpFile = resolve(
  process.env.HOME || process.env.USERPROFILE || "",
  ".config/Code/User/mcp.json",
);
const args = process.argv.slice(2);

function fail(message) {
  console.error(`agent-board-mcp install: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const result = {
    role: undefined,
    org: undefined,
    projectNumber: undefined,
    project: undefined,
    mcpFile: defaultMcpFile,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--role") result.role = next;
    else if (arg === "--org") result.org = next;
    else if (arg === "--project-number") result.projectNumber = next;
    else if (arg === "--project") result.project = next;
    else if (arg === "--mcp-file") result.mcpFile = resolve(next);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        `Usage: npm run install:mcp -- --role <developer|devops> [--org <org>] [--project-number <number>]\n\nBoard defaults are optional; each tool call can pass org and project_number instead.\nOptional: --mcp-file <path> (default: ${defaultMcpFile})`,
      );
      process.exit(0);
    } else fail(`unknown argument: ${arg}`);
    if (arg !== "--help" && arg !== "-h") index += 1;
  }
  if (!["developer", "devops"].includes(result.role))
    fail("--role must be developer or devops");
  if (result.org !== undefined && !result.org.trim()) fail("--org cannot be empty");
  if (result.projectNumber !== undefined && !/^[1-9][0-9]*$/.test(result.projectNumber))
    fail("--project-number must be a positive integer");
  return result;
}

function ensureBuilt() {
  if (existsSync(buildEntry)) return;
  execFileSync(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "build"],
    { cwd: root, stdio: "inherit" },
  );
  if (!existsSync(buildEntry)) fail("build/index.js was not produced");
  chmodSync(buildEntry, 0o755);
}

function install(options) {
  ensureBuilt();
  let current = { servers: {}, inputs: [] };
  if (existsSync(options.mcpFile)) {
    try {
      current = JSON.parse(readFileSync(options.mcpFile, "utf8"));
    } catch {
      fail(`could not parse ${options.mcpFile}; fix the JSON and retry`);
    }
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    fail(`${options.mcpFile} must contain a JSON object`);
  }
  if (
    !current.servers ||
    typeof current.servers !== "object" ||
    Array.isArray(current.servers)
  ) {
    current.servers = {};
  }
  const name = `agent-board-${options.role}`;
  const env = { AGENT_BOARD_ROLE: options.role };
  if (options.org) env.AGENT_BOARD_ORG = options.org;
  if (options.projectNumber) env.AGENT_BOARD_PROJECT_NUMBER = options.projectNumber;
  current.servers[name] = {
    type: "stdio",
    command: "node",
    args: [buildEntry],
    env,
  };
  mkdirSync(dirname(options.mcpFile), { recursive: true });
  const temporary = `${options.mcpFile}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(current, null, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temporary, options.mcpFile);
  console.log(`installed ${name} into ${options.mcpFile}`);
  console.log(`  role: ${options.role}`);
  if (options.org && options.projectNumber) {
    console.log(
      `  default board: ${options.org}/${options.projectNumber}${options.project ? ` — ${options.project}` : " — all projects"}`,
    );
  } else {
    console.log("  default board: none — pass org and project_number on each tool call");
  }
  console.log(`  server: node ${buildEntry}`);
}

install(parseArgs(args));
