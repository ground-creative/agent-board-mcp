import type { BoardConfig, Role } from "./types.js";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BoardConfig {
  const role = env.AGENT_BOARD_ROLE;
  if (role !== "developer" && role !== "devops") {
    throw new Error("AGENT_BOARD_ROLE must be either developer or devops");
  }
  const org = env.AGENT_BOARD_ORG?.trim();
  if (!org) {
    throw new Error("AGENT_BOARD_ORG is required");
  }
  const projectNumber = Number(env.AGENT_BOARD_PROJECT_NUMBER);
  if (!Number.isInteger(projectNumber) || projectNumber <= 0) {
    throw new Error("AGENT_BOARD_PROJECT_NUMBER must be a positive integer");
  }
  const projectName = env.AGENT_BOARD_PROJECT?.trim();
  if (!projectName) {
    throw new Error("AGENT_BOARD_PROJECT is required");
  }
  return { role: role as Role, org, projectNumber, projectName };
}
