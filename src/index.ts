import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { pathToFileURL } from "node:url";
import * as z from "zod/v4";
import { BoardService, PolicyError } from "./board-service.js";
import { loadConfig } from "./config.js";
import { GhBoardGateway } from "./github.js";
import type { CallContext, Role } from "./types.js";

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

const boardInput = z.object({
  org: z.string().optional().describe("GitHub organisation login; defaults to AGENT_BOARD_ORG"),
  project_number: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("GitHub Projects board number; defaults to AGENT_BOARD_PROJECT_NUMBER"),
  project: z
    .string()
    .min(1)
    .describe('Project field value, e.g. "Jinda Website", or "all" for every project on the board'),
});
const cardInput = boardInput.extend({
  repository: z.string().describe("GitHub repository in owner/repo form"),
  number: z.number().int().positive().describe("GitHub issue number, not the project item ID"),
});
const questionInput = cardInput.extend({ question: z.string().min(1) });
const handoffInput = cardInput.extend({
  report: z.string().min(1).describe("What changed and how it was verified"),
  pr_url: z.string().url().describe("Open pull request targeting dev"),
});

type BoardArgs = {
  org?: string | undefined;
  project_number?: number | undefined;
  project: string;
};

function registerTool(server: McpServer, role: Role, service: BoardService): void {
  const context = (args: BoardArgs): CallContext => {
    const ctx: CallContext = { role, project: args.project };
    if (args.org !== undefined) ctx.org = args.org;
    if (args.project_number !== undefined) ctx.projectNumber = args.project_number;
    return ctx;
  };
  const register = server.registerTool.bind(server) as unknown as Register;

  register(
    "board_whoami",
    {
      title: "Board identity",
      description: "Return the authenticated GitHub account and this server's role.",
      inputSchema: z.object({}),
    },
    async () => call(() => service.whoami({ role, project: "all" })),
  );

  register(
    "board_triage",
    {
      title: "Board triage",
      description:
        'Return cards that are this role\'s turn on the board. Filter by `project` to one Project field value, or pass "all" to cover the whole board. Developer cards are Todo, Requires followup or In progress; DevOps cards are Waiting or In review, plus every devops scratchpad in scope.',
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) => call(() => service.triage(context(args))),
  );

  register(
    "board_get_card",
    {
      title: "Read a card",
      description: "Read one issue-backed card by repository and issue number, checking it is on the selected board.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.getCard(context(args), repository, number)),
  );

  const newCardInput = boardInput.extend({
    repository: z.string().describe("owner/repo the issue belongs to"),
    title: z.string().min(1).describe("Card title, e.g. 'Fix: contact form rejects Italian phone numbers'"),
    body: z.string().min(1).describe("The task and what is needed"),
    priority: z.enum(["High", "Medium", "Low"]).optional(),
  });
  register(
    "board_create_card",
    {
      title: "Create a card",
      description:
        "Create a repository-backed issue on the board, assigned to the authenticated account, with its Project field set. New cards always start at Waiting. No unlinked issues are created.",
      inputSchema: newCardInput,
    },
    async ({ repository, title, body, priority, ...args }: z.infer<typeof newCardInput>) =>
      call(() => service.createIssueCard(context(args), { repository, title, body, priority })),
  );

  const draftInput = boardInput.extend({
    title: z.string().min(1),
    body: z.string().min(1),
    priority: z.enum(["High", "Medium", "Low"]).optional(),
  });
  register(
    "board_create_draft",
    {
      title: "Create a draft item",
      description:
        "Create a draft item on the board for work with no repository yet (Project value New Project or Miscellaneous), assigned to the authenticated account. New drafts start at Waiting.",
      inputSchema: draftInput,
    },
    async ({ title, body, priority, ...args }: z.infer<typeof draftInput>) =>
      call(() => service.createDraftCard(context(args), args.project, title, body, priority)),
  );

  register(
    "board_set_priority",
    {
      title: "Set card priority",
      description: "Set the Priority field on a card to High, Medium or Low, then read it back.",
      inputSchema: cardInput.extend({ priority: z.enum(["High", "Medium", "Low"]) }),
    },
    async ({ repository, number, priority, ...args }: z.infer<typeof cardInput> & { priority: string }) =>
      call(() => service.setCardPriority(context(args), repository, number, priority)),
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
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.developerStartCard(context(args), repository, number)),
  );

  register(
    "developer_ask_question",
    {
      title: "Ask a Reviewer question",
      description:
        "Post a signed question and move the card to Waiting so the Reviewer/DevOps can answer. Never sets Done or In review.",
      inputSchema: questionInput,
    },
    async ({ repository, number, question, ...args }: z.infer<typeof questionInput>) =>
      call(() => service.developerAskQuestion(context(args), repository, number, question)),
  );

  register(
    "developer_handoff_card",
    {
      title: "Hand off a Developer card",
      description:
        "Post a completion report, verify the pull request is open, unmerged and targets dev, then move the card to Waiting for DevOps.",
      inputSchema: handoffInput,
    },
    async ({ repository, number, report, pr_url, ...args }: z.infer<typeof handoffInput>) =>
      call(() => service.developerHandoffCard(context(args), repository, number, report, pr_url)),
  );

  }

  if (role === "devops") {
  register(
    "devops_edit_draft",
    {
      title: "Edit a draft item",
      description: "Replace a draft item's body with the complete new body, then read it back. Used for devops-owned records (scratchpad, environment, project drafts).",
      inputSchema: boardInput.extend({ title: z.string().min(1), body: z.string().min(1) }),
    },
    async ({ title, body, ...args }: z.infer<typeof boardInput> & { title: string; body: string }) =>
      call(() => service.devopsEditDraft(context(args), args.project, title, body)),
  );

  register(
    "devops_read_scratchpad",
    {
      title: "Read DevOps scratchpad",
      description: "Read the [devops scratchpad] <project> draft on the selected board.",
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) =>
      call(() => service.devopsReadScratchpad(context(args), args.project)),
  );

  register(
    "devops_write_scratchpad",
    {
      title: "Write DevOps scratchpad",
      description:
        "Replace the scratchpad body with the complete working-set document, rebuilt from the board and the open cards. Read back and verified.",
      inputSchema: boardInput.extend({ body: z.string().min(1).describe("The complete scratchpad body") }),
    },
    async (args: z.infer<typeof boardInput> & { body: string }) =>
      call(() => service.devopsWriteScratchpad(context(args), args.project, args.body)),
  );

  register(
    "devops_review_card",
    {
      title: "Start DevOps review",
      description:
        "Require the project's DevOps scratchpad to exist and be assigned to the DevOps account, then move a Waiting card to In review.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.devopsReviewCard(context(args), repository, number)),
  );

  register(
    "devops_return_card",
    {
      title: "Return a card",
      description:
        "Require the project scratchpad, post the reason and move an In review card to Requires followup for the Developer.",
      inputSchema: cardInput.extend({ reason: z.string().min(1) }),
    },
    async ({ repository, number, reason, ...args }: z.infer<typeof cardInput> & { reason: string }) =>
      call(() => service.devopsReturnCard(context(args), repository, number, reason)),
  );

  register(
    "devops_complete_card",
    {
      title: "Complete a card",
      description:
        "Require the project scratchpad, post the completion note, close the backing issue as completed and move an In review card to Done. Production still needs separate verification.",
      inputSchema: cardInput.extend({ note: z.string().min(1) }),
    },
    async ({ repository, number, note, ...args }: z.infer<typeof cardInput> & { note: string }) =>
      call(() => service.devopsCompleteCard(context(args), repository, number, note)),
  );

  register(
    "devops_verify_production",
    {
      title: "Verify production",
      description:
        "Require the project scratchpad, post live verification evidence and move a Done card to Production, closing the backing issue as completed. Works on an already-closed card too, for re-verification.",
      inputSchema: cardInput.extend({ evidence: z.string().min(1) }),
    },
    async ({ repository, number, evidence, ...args }: z.infer<typeof cardInput> & { evidence: string }) =>
      call(() => service.devopsVerifyProduction(context(args), repository, number, evidence)),
  );
  }
}

export function createServer(service: BoardService): McpServer {
  const server = new McpServer({ name: "agent-board-mcp", version: "0.2.0" });
  registerTool(server, service.config().role, service);
  return server;
}

export async function main(): Promise<void> {
  const config = loadConfig();
  const gateway = new GhBoardGateway();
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
