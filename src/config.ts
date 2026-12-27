import type { BoardConfig, Role } from "./types.js";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BoardConfig {
  const role = env.AGENT_BOARD_ROLE?.trim();
  if (role !== "developer" && role !== "devops") {
    throw new Error("AGENT_BOARD_ROLE must be developer or devops");
  }
  const org = env.AGENT_BOARD_ORG?.trim();
  const numberText = env.AGENT_BOARD_PROJECT_NUMBER?.trim();
  const projectNumber = numberText ? Number(numberText) : undefined;
  if (projectNumber !== undefined && (!Number.isInteger(projectNumber) || projectNumber <= 0)) {
    throw new Error("AGENT_BOARD_PROJECT_NUMBER must be a positive integer when set");
  }
  return {
    role: role as Role,
    ...(org ? { org } : {}),
    ...(projectNumber !== undefined ? { projectNumber } : {}),
  };
}
