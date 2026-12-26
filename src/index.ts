import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { pathToFileURL } from "node:url";
import * as z from "zod/v4";
import { BoardService, PolicyError } from "./board-service.js";
import { loadConfig } from "./config.js";
import { GhBoardGateway } from "./github.js";

type Register = (
  name: string,
  config: {
    title?: string;
    description: string;
    inputSchema: z.ZodTypeAny;
  },
  callback: (args: any) => Promise<ToolResult>,
) => void;

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

function text(value: unknown): ToolResult {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
  };
}

function failure(error: unknown): ToolResult {
  const message =
    error instanceof PolicyError || error instanceof Error
      ? error.message
      : "unexpected board operation error";
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

async function call(callback: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return text(await callback());
  } catch (error) {
    return failure(error);
  }
}

const cardInput = z.object({
  repository: z.string().describe("GitHub repository in owner/repo form"),
  number: z.number().int().positive().describe("GitHub issue number, not the project item ID"),
});
const questionInput = cardInput.extend({ question: z.string().min(1) });
const handoffInput = cardInput.extend({
  report: z.string().min(1).describe("What changed and how it was verified"),
  pr_url: z.string().url().describe("Open pull request targeting dev"),
});

function registerTool(server: McpServer, role: "developer" | "devops", service: BoardService): void {
  const register = server.registerTool.bind(server) as unknown as Register;

  register(
    "board_whoami",
    {
      title: "Board identity",
      description: "Return the authenticated GitHub account and the configured board role.",
      inputSchema: z.object({}),
    },
    async () => call(() => service.whoami()),
  );

  register(
    "board_triage",
    {
      title: "Board triage",
      description:
        "Return cards that are the configured role's turn, limited to the configured project. Developer cards are Todo, Requires followup or In progress; DevOps cards are Waiting or In review, with the scratchpad included.",
      inputSchema: z.object({}),
    },
    async () => call(() => service.triage()),
  );

  register(
    "board_get_card",
    {
      title: "Read a card",
      description: "Read one issue-backed card in the configured project by repository and issue number.",
      inputSchema: cardInput,
    },
    async ({ repository, number }: z.infer<typeof cardInput>) =>
      call(() => service.getCard(repository, number)),
  );

  if (role === "developer") {
    register(
      "developer_start_card",
      {
        title: "Start a Developer card",
        description:
          "Move a card from Todo, Requires followup or Waiting to In progress. Enforces one active Developer card and preserves assignee and issue state.",
        inputSchema: cardInput,
      },
      async ({ repository, number }: z.infer<typeof cardInput>) =>
        call(() => service.developerStartCard(repository, number)),
    );

    register(
      "developer_ask_question",
      {
        title: "Ask a Reviewer question",
        description:
          "Post a signed question and move the card to Waiting so the Reviewer/DevOps can answer. Never sets Done or In review.",
        inputSchema: questionInput,
      },
      async ({ repository, number, question }: z.infer<typeof questionInput>) =>
        call(() => service.developerAskQuestion(repository, number, question)),
    );

    register(
      "developer_handoff_card",
      {
        title: "Hand off a Developer card",
        description:
          "Post a completion report, verify the pull request is open, unmerged and targets dev, then move the card to Waiting for DevOps.",
        inputSchema: handoffInput,
      },
      async ({ repository, number, report, pr_url }: z.infer<typeof handoffInput>) =>
        call(() => service.developerHandoffCard(repository, number, report, pr_url)),
    );
  }

  if (role === "devops") {
    register(
      "devops_read_scratchpad",
      {
        title: "Read DevOps scratchpad",
        description: "Read the project's DevOps scratchpad and its current focus.",
        inputSchema: z.object({}),
      },
      async () => call(() => service.devopsReadScratchpad()),
    );

    register(
      "devops_write_scratchpad",
      {
        title: "Write DevOps scratchpad",
        description:
          "Append a dated scratchpad entry and optionally set the focus to one card before a DevOps operation.",
        inputSchema: z.object({
          entry: z.string().min(1),
          focus_repository: z.string().optional().describe("owner/repo of the selected card"),
          focus_number: z.number().int().positive().optional().describe("issue number of the selected card"),
        }),
      },
      async ({
        entry,
        focus_repository,
        focus_number,
      }: {
        entry: string;
        focus_repository?: string;
        focus_number?: number;
      }) =>
        call(() => {
          if ((focus_repository === undefined) !== (focus_number === undefined)) {
            throw new PolicyError("focus_repository and focus_number must be supplied together");
          }
          return service.devopsWriteScratchpad(
            entry,
            focus_repository && focus_number
              ? { repository: focus_repository, number: focus_number }
              : undefined,
          );
        }),
    );

    register(
      "devops_review_card",
      {
        title: "Start DevOps review",
        description:
          "Require the scratchpad to focus on this card and move a Waiting card to In review. DevOps-only status transition.",
        inputSchema: cardInput,
      },
      async ({ repository, number }: z.infer<typeof cardInput>) =>
        call(() => service.devopsReviewCard(repository, number)),
    );

    register(
      "devops_return_card",
      {
        title: "Return a card",
        description:
          "Require scratchpad focus, post the reason and move an In review card to Requires followup for the Developer.",
        inputSchema: cardInput.extend({ reason: z.string().min(1) }),
      },
      async ({ repository, number, reason }: { repository: string; number: number; reason: string }) =>
        call(() => service.devopsReturnCard(repository, number, reason)),
    );

    register(
      "devops_complete_card",
      {
        title: "Complete a card",
        description:
          "Require scratchpad focus, post the completion note and move an In review card to Done. Production still needs separate verification.",
        inputSchema: cardInput.extend({ note: z.string().min(1) }),
      },
      async ({ repository, number, note }: { repository: string; number: number; note: string }) =>
        call(() => service.devopsCompleteCard(repository, number, note)),
    );

    register(
      "devops_verify_production",
      {
        title: "Verify production",
        description:
          "Require scratchpad focus, post live verification evidence and move a Done card to Production.",
        inputSchema: cardInput.extend({ evidence: z.string().min(1) }),
      },
      async ({ repository, number, evidence }: { repository: string; number: number; evidence: string }) =>
        call(() => service.devopsVerifyProduction(repository, number, evidence)),
    );
  }
}

export function createServer(service: BoardService): McpServer {
  const server = new McpServer({ name: "agent-board-mcp", version: "0.1.0" });
  registerTool(server, service.config().role, service);
  return server;
}

export async function main(): Promise<void> {
  const config = loadConfig();
  const gateway = new GhBoardGateway(config);
  const service = new BoardService(gateway, config);
  serveStdio(() => createServer(service), {
    onerror: (error) => console.error(`agent-board-mcp: ${error.message}`),
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(
      `agent-board-mcp: ${error instanceof Error ? error.message : "startup failed"}`,
    );
    process.exitCode = 1;
  });
}
