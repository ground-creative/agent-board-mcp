import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { check, install, parseArgs, serverEntry, uninstall } from "../scripts/install.mjs";

const homes: string[] = [];
function home(): string {
  const path = mkdtempSync(join(tmpdir(), "agent-board-install-"));
  homes.push(path);
  return path;
}

afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});

function options(root: string, extra: string[] = [], role = "developer") {
  const entry = join(root, "managed", "index.js");
  const launcher = join(root, "managed", "launch");
  return parseArgs([
    "--role", role, "--harness", "copilot", "--entry", entry,
    "--launcher", launcher, ...extra,
  ], { HOME: root });
}

function roleOptions(root: string, role: string) {
  const entry = join(root, "managed", role, "index.js");
  const launcher = join(root, "managed", role, "launch");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, "// test");
  writeFileSync(launcher, "// test");
  return parseArgs([
    "--role", role, "--harness", "copilot", "--entry", entry,
    "--launcher", launcher,
  ], { HOME: root });
}

describe("managed MCP installer", () => {
  it("accepts either role and rejects an unknown role or token arguments", () => {
    for (const role of ["developer", "devops"]) {
      const parsed = options(home(), [], role);
      expect(parsed.role).toBe(role);
      expect(serverEntry(parsed).env.AGENT_BOARD_ROLE).toBe(role);
    }
    expect(() => parseArgs(["--role", "auditor"])).toThrow(/--role developer\|devops/);
    expect(() => parseArgs(["--token", "secret"])).toThrow(/unknown argument/);
  });

  it("stores only the private launcher, never a token or token environment reference", () => {
    for (const role of ["developer", "devops"]) {
      const entry = serverEntry(options(home(), [], role));
      expect(entry.command).toContain("managed/launch");
      expect(entry.args).toHaveLength(2);
      expect(entry.env.AGENT_BOARD_ROLE).toBe(role);
      expect(entry.env.GITHUB_TOKEN).toBeUndefined();
      expect(JSON.stringify(entry)).not.toContain("TOKEN");
    }
  });

  it("installs only Developer into native Copilot and VS Code configurations and preserves other servers", () => {
    const root = home();
    const nativeFile = join(root, ".copilot", "mcp-config.json");
    const vscodeFile = join(root, ".config", "Code", "User", "mcp.json");
    const entry = join(root, "managed", "index.js");
    mkdirSync(join(root, ".copilot"), { recursive: true });
    mkdirSync(join(root, ".config", "Code", "User"), { recursive: true });
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(entry, "// test");
    const opts = options(root);
    writeFileSync(opts.launcher, "// test");
    writeFileSync(nativeFile, JSON.stringify({ mcpServers: { unrelated: { type: "stdio", command: "other" } } }));
    writeFileSync(vscodeFile, JSON.stringify({
      servers: {
        "agent-board-devops": { type: "stdio", command: "node", args: ["/devops/build/index.js"], env: { AGENT_BOARD_ROLE: "devops" } },
        unrelated: { type: "stdio", command: "other" },
      },
    }));
    install(opts);

    const native = JSON.parse(readFileSync(nativeFile, "utf8"));
    expect(native.mcpServers["agent-board-developer"].args).toEqual([process.execPath, entry]);
    expect(native.mcpServers["agent-board-devops"]).toBeUndefined();
    expect(native.mcpServers.unrelated.command).toBe("other");
    const vscode = JSON.parse(readFileSync(vscodeFile, "utf8"));
    expect(vscode.servers["agent-board-developer"]).toEqual(serverEntry(opts));
    expect(vscode.servers["agent-board-devops"].env.AGENT_BOARD_ROLE).toBe("devops");
    expect(vscode.servers.unrelated.command).toBe("other");
    expect(check(opts)).toEqual(serverEntry(opts));
    expect(install(opts)).toEqual(serverEntry(opts));

    uninstall(opts);
    const afterNative = JSON.parse(readFileSync(nativeFile, "utf8"));
    expect(afterNative.mcpServers["agent-board-developer"]).toBeUndefined();
    expect(afterNative.mcpServers.unrelated.command).toBe("other");
    const afterVscode = JSON.parse(readFileSync(vscodeFile, "utf8"));
    expect(afterVscode.servers["agent-board-developer"]).toBeUndefined();
    expect(afterVscode.servers["agent-board-devops"].env.AGENT_BOARD_ROLE).toBe("devops");
    expect(afterVscode.servers.unrelated.command).toBe("other");
  });

  it("installs DevOps beside an existing Developer entry and removes only DevOps", () => {
    const root = home();
    const developer = roleOptions(root, "developer");
    const devops = roleOptions(root, "devops");
    install(developer);
    install(devops);
    const nativeFile = join(root, ".copilot", "mcp-config.json");
    const vscodeFile = join(root, ".config", "Code", "User", "mcp.json");
    const native = JSON.parse(readFileSync(nativeFile, "utf8"));
    expect(native.mcpServers["agent-board-developer"]).toEqual(serverEntry(developer));
    expect(native.mcpServers["agent-board-devops"]).toEqual(serverEntry(devops));
    expect(native.mcpServers["agent-board-devops"].env.AGENT_BOARD_ROLE).toBe("devops");
    const vscode = JSON.parse(readFileSync(vscodeFile, "utf8"));
    expect(vscode.servers["agent-board-developer"]).toEqual(serverEntry(developer));
    expect(vscode.servers["agent-board-devops"]).toEqual(serverEntry(devops));
    expect(check(devops)).toEqual(serverEntry(devops));

    uninstall(devops);
    const afterNative = JSON.parse(readFileSync(nativeFile, "utf8"));
    expect(afterNative.mcpServers["agent-board-devops"]).toBeUndefined();
    expect(afterNative.mcpServers["agent-board-developer"]).toEqual(serverEntry(developer));
    const afterVscode = JSON.parse(readFileSync(vscodeFile, "utf8"));
    expect(afterVscode.servers["agent-board-devops"]).toBeUndefined();
    expect(afterVscode.servers["agent-board-developer"]).toEqual(serverEntry(developer));
  });

  it("registers Claude under the role's own server name", () => {
    const root = home();
    const entry = join(root, "managed", "index.js");
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(entry, "// test");
    const launcher = join(root, "managed", "launch");
    writeFileSync(launcher, "// test");
    const cli = join(root, "fake-claude.mjs");
    writeFileSync(cli, `import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ${JSON.stringify(join(root, "calls.json"))};
const args = process.argv.slice(2);
const calls = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
calls.push(args);
writeFileSync(file, JSON.stringify(calls));
if (args[1] === "get") {
  const added = calls.find(c => c[1] === "add-json");
  if (added) console.log(added[4] + ": " + JSON.parse(added[5]).args[1]);
  else process.exit(1);
}
`);
    const shim = join(root, "claude");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 });
    const opts = parseArgs([
      "--role", "devops", "--harness", "claude", "--entry", entry, "--launcher", launcher,
    ], { HOME: root, CLAUDE_CLI: shim, PATH: process.env.PATH });

    install(opts);
    const calls = JSON.parse(readFileSync(join(root, "calls.json"), "utf8"));
    const record = calls.find((c: string[]) => c[1] === "add-json");
    expect(record.slice(0, 5)).toEqual(["mcp", "add-json", "--scope", "user", "agent-board-devops"]);
    expect(JSON.parse(record[5])).toEqual(serverEntry(opts));
    expect(serverEntry(opts).env.AGENT_BOARD_ROLE).toBe("devops");

    uninstall(opts);
    const after = JSON.parse(readFileSync(join(root, "calls.json"), "utf8"));
    expect(after.some((c: string[]) => c[1] === "remove" && c[4] === "agent-board-devops")).toBe(true);
  });

  it("registers Claude through its CLI with a token reference", () => {
    const root = home();
    const entry = join(root, "managed", "index.js");
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(entry, "// test");
    const copilotOptions = options(root);
    writeFileSync(copilotOptions.launcher, "// test");
    const cli = join(root, "fake-claude.mjs");
    writeFileSync(cli, `import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ${JSON.stringify(join(root, "calls.json"))};
const args = process.argv.slice(2);
const calls = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
calls.push({ args, claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null });
writeFileSync(file, JSON.stringify(calls));
if (args[1] === "get") {
  if (calls.some(c => c.args[1] === "add-json")) console.log("agent-board-developer: ${entry}");
  else process.exit(1);
}
`);
    const shim = join(root, "claude");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 });
    const opts = parseArgs([
      "--role", "developer", "--harness", "claude", "--entry", entry,
      "--launcher", copilotOptions.launcher,
    ], { HOME: root, CLAUDE_CLI: shim, PATH: process.env.PATH });

    install(opts);
    const calls = JSON.parse(readFileSync(join(root, "calls.json"), "utf8"));
    const record = calls.find((c: { args: string[] }) => c.args[1] === "add-json");
    expect(record).toBeDefined();
    const args = record.args;
    expect(args.slice(0, 5)).toEqual(["mcp", "add-json", "--scope", "user", "agent-board-developer"]);
    expect(JSON.parse(args[5])).toEqual(serverEntry(opts));
    expect(args.join(" ")).not.toContain("TOKEN");
    // Must not override Claude's default config location ($HOME/.claude.json).
    expect(record.claudeConfigDir).toBeNull();
    expect(opts.env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it("repairs a missing Claude registration instead of failing", () => {
    const root = home();
    const entry = join(root, "managed", "index.js");
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(entry, "// test");
    const copilotOptions = options(root);
    writeFileSync(copilotOptions.launcher, "// test");
    const cli = join(root, "fake-claude.mjs");
    // First `mcp get` fails (not registered); after add-json it succeeds.
    writeFileSync(cli, `import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ${JSON.stringify(join(root, "calls.json"))};
const args = process.argv.slice(2);
const calls = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
calls.push(args);
writeFileSync(file, JSON.stringify(calls));
if (args[1] === "get") {
  if (calls.some(c => c[1] === "add-json")) console.log("agent-board-developer: ${entry}");
  else process.exit(1);
}
`);
    const shim = join(root, "claude");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 });
    const opts = parseArgs([
      "--role", "developer", "--harness", "claude", "--entry", entry,
      "--launcher", copilotOptions.launcher,
    ], { HOME: root, CLAUDE_CLI: shim, PATH: process.env.PATH });

    expect(() => install(opts)).not.toThrow();
    const calls = JSON.parse(readFileSync(join(root, "calls.json"), "utf8"));
    expect(calls.some((c: string[]) => c[1] === "add-json")).toBe(true);
  });

  it("preserves an explicitly set CLAUDE_CONFIG_DIR for Claude", () => {
    const root = home();
    const entry = join(root, "managed", "index.js");
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(entry, "// test");
    const copilotOptions = options(root);
    writeFileSync(copilotOptions.launcher, "// test");
    const cli = join(root, "fake-claude.mjs");
    writeFileSync(cli, `import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ${JSON.stringify(join(root, "calls.json"))};
const args = process.argv.slice(2);
const calls = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
calls.push({ args, claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null });
writeFileSync(file, JSON.stringify(calls));
if (args[1] === "get") {
  if (calls.some(c => c.args[1] === "add-json")) console.log("agent-board-developer: ${entry}");
  else process.exit(1);
}
`);
    const shim = join(root, "claude");
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 });
    const custom = join(root, "custom-claude");
    const opts = parseArgs([
      "--role", "developer", "--harness", "claude", "--entry", entry,
      "--launcher", copilotOptions.launcher,
    ], { HOME: root, CLAUDE_CLI: shim, CLAUDE_CONFIG_DIR: custom, PATH: process.env.PATH });

    install(opts);
    const calls = JSON.parse(readFileSync(join(root, "calls.json"), "utf8"));
    expect(calls[0].claudeConfigDir).toBe(custom);
  });

  it("refuses to remove a locally modified entry", () => {
    const root = home();
    const opts = options(root);
    mkdirSync(join(root, "managed"), { recursive: true });
    writeFileSync(opts.entry, "// test");
    writeFileSync(opts.launcher, "// test");
    install(opts);
    const file = join(root, ".copilot", "mcp-config.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    config.mcpServers["agent-board-developer"].env.AGENT_BOARD_ORG = "changed";
    writeFileSync(file, JSON.stringify(config));

    expect(() => check(opts)).toThrow(/differs/);
    expect(() => uninstall(opts)).toThrow(/modified/);
  });

  it("reports a clear error when the claude CLI is missing", () => {
    const root = home();
    mkdirSync(join(root, "managed"), { recursive: true });
    const entry = join(root, "managed", "index.js");
    const launcher = join(root, "managed", "launch");
    writeFileSync(entry, "// test");
    writeFileSync(launcher, "// test");
    const opts = parseArgs([
      "--role", "developer", "--harness", "claude", "--entry", entry, "--launcher", launcher,
    ], { HOME: root, CLAUDE_CLI: join(root, "missing-claude"), PATH: "/nonexistent" });
    expect(() => install(opts)).toThrow(/claude CLI not found/);
  });
});
