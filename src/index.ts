import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { pathToFileURL } from "node:url";
import * as z from "zod/v4";
import { BoardService, PolicyError } from "./board-service.js";
import { loadConfig } from "./config.js";
import { GhBoardGateway } from "./github.js";
import { PACKAGE_VERSION } from "./version.js";
import type { CallContext, Role, Status } from "./types.js";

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
    .describe('Project field value, e.g. "Jinda Website" — call board_projects to see the valid ones'),
});
const cardInput = boardInput.extend({
  repository: z.string().describe("GitHub repository in owner/repo form"),
  number: z.number().int().positive().describe("GitHub issue number, not the project item ID"),
});
const repositoryInput = z.object({
  repository: z.string().describe("Working GitHub repository in owner/repo form"),
});
const questionInput = cardInput.extend({ question: z.string().min(1) });
const handoffInput = cardInput.extend({
  report: z.string().min(1).describe("What changed and how it was verified"),
  pr_url: z
    .string()
    .url()
    .optional()
    .describe(
      "Open pull request targeting dev — required only when the change went through a pull request. Omit it for ordinary documented work pushed straight to dev.",
    ),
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
    async () => call(() => service.whoami({ role, project: "whoami" })),
  );

  register(
    "board_triage",
    {
      title: "Board triage",
      description:
        'Return work that is this role\'s turn in one project. `project` is required and never inferred — call board_projects to see the Project values. Developer: own open issue cards at Todo, Requires followup or In progress, plus own ordinary drafts at Requires followup. DevOps: issue cards at Waiting or In review, own In progress cards, and active devops scratchpads. Finished cards and DevOps records are not Developer work.',
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) => call(() => service.triage(context(args))),
  );

  register(
    "board_get_card",
    {
      title: "Read a card",
      description: "Read one issue-backed card in the selected project, including its complete paginated comment conversation. Developer: only a card assigned to the authenticated account; DevOps: any card in scope.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.getCard(context(args), repository, number)),
  );

  const listInput = boardInput.extend({
    status: z
      .enum(["open", "finished", "all"])
      .optional()
      .describe('Filter by lifecycle: "open" (default, anything not Done/Production), "finished", or "all"'),
  });
  register(
    "board_list",
    {
      title: "List the project board",
      description:
        'List every item in one project as compact rows (type, number or "-" for a draft, title, status, project, assignees, repository, url) — for an activity check, not a role turn. `project` is required and never inferred — call board_projects to see the Project values. `status` filters by lifecycle and defaults to "open" (anything not Done/Production, drafts included since a draft has no issue state). DevOps sees every item in the project; the Developer sees only their own assigned cards and never a devops record (scratchpad, environment, routine, host, summary). No bodies and no comments — read one item with board_get_card.',
      inputSchema: listInput,
    },
    async (args: z.infer<typeof listInput>) =>
      call(() => service.listItems(context(args), args.status)),
  );

  const projectInput = z.object({
    org: z.string().optional().describe("GitHub organisation login; defaults to AGENT_BOARD_ORG"),
    project_number: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("GitHub Projects board number; defaults to AGENT_BOARD_PROJECT_NUMBER"),
  });
  register(
    "board_projects",
    {
      title: "List the board's projects",
      description:
        'Every Project value on the board with a rollup: open/finished counts, open counts per status (only non-zero), the newest updatedAt, the devops summary body ("" when none), and the open items as short rows (number or "-" for a draft, status, assignees, title; no bodies, no comments). Call this first when the Project value is not already declared by the working repository. Devops records (scratchpad, environment, summary) are excluded from the items. Read-only; both roles.',
      inputSchema: projectInput,
    },
    async (args: z.infer<typeof projectInput>) =>
      call(() => service.listProjects(context({ ...args, project: "" }))),
  );

  if (role === "developer") {
    register(
      "board_notifications",
      {
        title: "List repository notifications",
        description: "List unread notification metadata for one working repository. Call after board_triage. Read the linked card or draft before marking a notification read. Returns thread IDs, subject metadata and timestamps, not comment bodies; never starts work automatically.",
        inputSchema: repositoryInput,
      },
      async ({ repository }: z.infer<typeof repositoryInput>) =>
        call(() => service.listNotifications({ role, project: "notifications" }, repository)),
    );
    register(
      "board_mark_notification_read",
      {
        title: "Mark one notification read",
        description: "Mark one repository notification thread as read after its linked card or draft has been read. Does not change a card, its status, or any other notification.",
        inputSchema: repositoryInput.extend({
          thread_id: z.string().regex(/^\d+$/).describe("Thread ID returned by board_notifications"),
        }),
      },
      async ({ repository, thread_id }: { repository: string; thread_id: string }) =>
        call(() => service.markNotificationRead({ role, project: "notifications" }, repository, thread_id)),
    );
    register(
      "board_watch_repository",
      {
        title: "Watch a working repository",
        description: "Subscribe the authenticated Developer account to activity in the selected working repository. Call once when a repository becomes a working project; reads back the subscription.",
        inputSchema: repositoryInput,
      },
      async ({ repository }: z.infer<typeof repositoryInput>) =>
        call(() => service.watchRepository({ role, project: "notifications" }, repository)),
    );
  }

  const newCardInput = boardInput.extend({
    repository: z.string().describe("owner/repo the issue belongs to"),
    title: z.string().min(1).describe("Card title, e.g. 'Fix: contact form rejects Italian phone numbers'"),
    body: z.string().min(1).describe("The task and what is needed"),
    priority: z.enum(["High", "Medium", "Low"]).optional(),
    assignee: z
      .string()
      .min(1)
      .describe(
        'REQUIRED — pass "self" for the authenticated account. Developer may assign only itself; DevOps uses "self" or the assignable GitHub login that owns the work.',
      ),
  });
  register(
    "board_create_card",
    {
      title: "Create a card",
      description:
        "Create a repository-backed issue on the board with its Project field set. `assignee` is required: \"self\" or the GitHub login the work belongs to (developer: itself only; devops: itself or an assignable account on that repository). A new card lands at Todo when devops creates it and at Waiting when the developer creates it — the handover. No unlinked issues are created.",
      inputSchema: newCardInput,
    },
    async ({ repository, title, body, priority, assignee, ...args }: z.infer<typeof newCardInput>) =>
      call(() => service.createIssueCard(context(args), { repository, title, body, priority, assignee })),
  );

  const draftInput = boardInput.extend({
    title: z.string().min(1),
    body: z.string().min(1),
    priority: z.enum(["High", "Medium", "Low"]).optional(),
    assignee: z
      .string()
      .min(1)
      .describe(
        'REQUIRED — pass "self" for the authenticated account. Developer may assign only itself; DevOps passes the GitHub login that owns the conversation.',
      ),
  });
  register(
    "board_create_draft",
    {
      title: "Create a draft item",
      description:
        "Create a draft item for work with no repository (Project New Project or Miscellaneous). `assignee` is required: Developer uses \"self\"; DevOps supplies the GitHub login that owns the conversation. Developer-created drafts start at Waiting; DevOps-created drafts start at Requires followup.",
      inputSchema: draftInput,
    },
    async ({ title, body, priority, assignee, ...args }: z.infer<typeof draftInput>) =>
      call(() => service.createDraftCard(context(args), args.project, title, body, priority, assignee)),
  );

  register(
    "board_set_priority",
    {
      title: "Set card priority",
      description: "Set Priority on an issue-backed card in scope, then read it back. Developer: only a card assigned to the authenticated account.",
      inputSchema: cardInput.extend({ priority: z.enum(["High", "Medium", "Low"]) }),
    },
    async ({ repository, number, priority, ...args }: z.infer<typeof cardInput> & { priority: string }) =>
      call(() => service.setCardPriority(context(args), repository, number, priority)),
  );

  register(
    "board_comment",
    {
      title: "Comment on a card",
      description:
        "Post a signed comment on an issue-backed card. Nothing else changes — status, assignees and the issue stay as they are. Devops may comment on any card in the project; the Developer only on a card assigned to itself. For a status change use the transition tools instead.",
      inputSchema: cardInput.extend({ body: z.string().min(1).describe("The comment text") }),
    },
    async ({ repository, number, body, ...args }: z.infer<typeof cardInput> & { body: string }) =>
      call(() => service.commentCard(context(args), repository, number, body)),
  );

  register(
    "board_edit_comment",
    {
      title: "Edit a comment",
      description:
        "Replace a comment's text. Only its author may edit it, and Developer must also be assigned to the card. The new text is signed by the server and read back. `comment_id` comes from board_get_card's complete comment list.",
      inputSchema: cardInput.extend({
        comment_id: z.string().min(1).describe("Comment node id, from board_get_card's comments"),
        body: z.string().min(1).describe("The complete new comment text"),
      }),
    },
    async ({ repository, number, comment_id, body, ...args }: z.infer<typeof cardInput> & { comment_id: string; body: string }) =>
      call(() => service.editComment(context(args), repository, number, comment_id, body)),
  );

  register(
    "board_draft_read",
    {
      title: "Read a draft conversation",
      description:
        "Read a draft item (work with no repository: New Project, Miscellaneous) as its dated, authored sections. `messages` is `[{ date, author, body }]` — one section per `### <date> — <author>` block; a legacy body with no sections is returned as one undated message. Developer: only a draft assigned to itself. Managed devops records are refused. `project` + exact `title` identify the draft (drafts have no number).",
      inputSchema: boardInput.extend({ title: z.string().min(1).describe("Exact draft title") }),
    },
    async ({ title, ...args }: z.infer<typeof boardInput> & { title: string }) =>
      call(() => service.draftRead(context(args), args.project, title)),
  );

  register(
    "board_draft_reply",
    {
      title: "Reply in a draft",
      description:
        "Append a new section `### <date> — <your login>` to a draft and move the status to the other side's turn — the Developer's reply sets Waiting (devops's turn), devops's reply sets Requires followup (developer's turn). The draft is identified by `project` + exact `title`. Developer: only a draft assigned to itself. Managed devops records are refused.",
      inputSchema: boardInput.extend({
        title: z.string().min(1).describe("Exact draft title"),
        body: z.string().min(1).describe("The reply text"),
      }),
    },
    async ({ title, body, ...args }: z.infer<typeof boardInput> & { title: string; body: string }) =>
      call(() => service.draftReply(context(args), args.project, title, body)),
  );

  register(
    "board_draft_edit_section",
    {
      title: "Edit one of your draft sections",
      description:
        "Replace the text of one section of a draft — only a section written by you may be edited (the index is the position in board_draft_read's `messages`). The section's date and author are kept.",
      inputSchema: boardInput.extend({
        title: z.string().min(1).describe("Exact draft title"),
        index: z.number().int().min(0).describe("Section index, from board_draft_read's messages"),
        body: z.string().min(1).describe("The complete new section text"),
      }),
    },
    async ({
      title,
      index,
      body,
      ...args
    }: z.infer<typeof boardInput> & { title: string; index: number; body: string }) =>
      call(() => service.draftEditSection(context(args), args.project, title, index, body)),
  );

  register(
    "board_edit_card_body",
    {
      title: "Edit a card body",
      description:
        "Replace the body of an issue-backed card you created, then read it back. Developer must also be assigned to the card; DevOps may edit a card it created even when assigned to Developer. Signed by the server; previous text is overwritten.",
      inputSchema: cardInput.extend({ body: z.string().min(1).describe("The complete new card body") }),
    },
    async ({ repository, number, body, ...args }: z.infer<typeof cardInput> & { body: string }) =>
      call(() => service.editCardBody(context(args), repository, number, body)),
  );

  register(
    "board_delete_item",
    {
      title: "Delete a card or draft",
      description:
        'Remove an item from the board. Devops may remove any card or draft in the project; the Developer only a card or draft assigned to itself. Managed devops records (scratchpad, environment, summary) are refused — use their own tools. Pass repository and number for an issue-backed card, or the exact title for a draft. An issue-backed card also has its backing issue deleted; a draft is removed from the board only.',
      inputSchema: boardInput.extend({
        repository: z.string().optional().describe("owner/repo of the card; pair with number"),
        number: z.number().int().positive().optional().describe("issue number of the card"),
        title: z.string().min(1).optional().describe("exact title of a draft"),
      }),
    },
    async (args: z.infer<typeof boardInput> & { repository?: string; number?: number; title?: string }) =>
      call(
        () =>
          service.deleteItem(context(args), {
            ...(args.repository !== undefined ? { repository: args.repository } : {}),
            ...(args.number !== undefined ? { number: args.number } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
          }),
      ),
  );

  if (role === "developer") {
  register(
    "developer_start_card",
    {
      title: "Start a Developer card",
      description:
        "Move a card from Todo or Requires followup to In progress. Enforces one active Developer card and preserves assignee and issue state.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.developerStartCard(context(args), repository, number)),
  );

  register(
    "developer_set_status",
    {
      title: "Set a Developer card status",
      description:
        "Move one of your own cards among the Developer's statuses — Todo, In progress or Waiting. Source must be a Developer turn (Todo, Requires followup, In progress); no comment is posted. Setting In progress enforces one active Developer card. Use developer_ask_question / developer_handoff_card for the commented handover to Waiting.",
      inputSchema: cardInput.extend({
        status: z
          .enum(["Todo", "In progress", "Waiting"])
          .describe("Target status: Todo, In progress or Waiting"),
      }),
    },
    async ({ repository, number, status, ...args }: z.infer<typeof cardInput> & { status: Status }) =>
      call(() => service.developerSetStatus(context(args), repository, number, status)),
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
        "Post a completion report and move the card to Waiting for DevOps. Pass `pr_url` when the change went through a pull request (it must be open, unmerged and target dev); omit it for ordinary documented work pushed straight to dev.",
      inputSchema: handoffInput,
    },
    async ({ repository, number, report, pr_url, ...args }: z.infer<typeof handoffInput>) =>
      call(() => service.developerHandoffCard(context(args), repository, number, report, pr_url)),
  );

  register(
    "developer_open_pull_request",
    {
      title: "Open a pull request for a card",
      description:
        "Open the pull request for a card: `head` is the topic branch, the base is always `dev` (never `main`). The body is signed and names the card. Returns the PR url and its base/head — pass the url to `developer_handoff_card` when the work is ready.",
      inputSchema: cardInput.extend({
        title: z.string().min(1).describe("Pull request title"),
        body: z.string().min(1).describe("What changed and how it was verified — the card is named automatically"),
        head: z.string().min(1).describe("Topic branch name (not dev or main)"),
      }),
    },
    async ({
      repository,
      number,
      title,
      body,
      head,
      ...args
    }: z.infer<typeof cardInput> & { title: string; body: string; head: string }) =>
      call(() => service.developerOpenPullRequest(context(args), repository, number, { title, body, head })),
  );

  }

  if (role === "devops") {
  register(
    "devops_summary_set",
    {
      title: "Write or delete a project summary",
      description:
        "Write the project's summary record `[devops summary] <project>`: a non-empty `body` creates the draft when absent (assigned devops, Project set, status Done) or replaces its body; `body: null` (or an empty string) deletes the record. Signed and read back. `board_projects` returns each summary body — an absent summary is an empty field there, not an empty card.",
      inputSchema: boardInput.extend({
        body: z
          .string()
          .nullable()
          .describe("The summary text; null (or empty) deletes the summary record"),
      }),
    },
    async (args: z.infer<typeof boardInput> & { body: string | null }) =>
      call(() => service.devopsSummarySet(context(args), args.project, args.body)),
  );

  register(
    "devops_read_scratchpad",
    {
      title: "Read DevOps scratchpad",
      description:
        "Read the project's current [devops scratchpad] draft — the active pad when there is one, else the most recently updated pad (a pad closed to Done still counts). Returns null when the project has no pad.",
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) =>
      call(() => service.devopsReadScratchpad(context(args), args.project)),
  );

  const checklistItem = z.object({
    text: z.string().min(1),
    checked: z.boolean(),
  });

  register(
    "devops_scratchpad_set_card",
    {
      title: "Set a scratchpad card entry",
      description:
        "Add or replace one card entry in the project's DevOps scratchpad, keyed by card number. When the project has no active pad, a new pad is opened at In progress — a pad closed to Done stays closed as the record of its working set, and a new dated pad carries the next one. The card heading `### Card #<n>` is filled from the board card; the card may be open or closed (a Done card still needs the entry before its Production move). checklist is required and replaces the whole list — at least one item per card; cards are separated by a `---` divider. A card's last unchecked item can be ticked only once the card is Production (or Done/Production for a devops-owned card). The pad's status is derived: In progress, or Done once every card's items are checked.",
      inputSchema: boardInput.extend({
        card: z.number().int().positive().describe("Card number in the selected project — open or closed"),
        checklist: z.array(checklistItem).min(1).describe("The card's full checklist — at least one item"),
      }),
    },
    async ({
      card,
      checklist,
      ...args
    }: z.infer<typeof boardInput> & {
      card: number;
      checklist: { text: string; checked: boolean }[];
    }) =>
      call(() =>
        service.devopsScratchpadSetCard(context(args), {
          project: args.project,
          card,
          checklist,
        }),
      ),
  );

  register(
    "devops_scratchpad_delete_card",
    {
      title: "Delete a scratchpad card entry",
      description: "Remove one card entry from the project's DevOps scratchpad, keyed by card number.",
      inputSchema: boardInput.extend({
        card: z.number().int().positive().describe("Open card number in the selected project"),
      }),
    },
    async ({ card, ...args }: z.infer<typeof boardInput> & { card: number }) =>
      call(() => service.devopsScratchpadDeleteCard(context(args), { project: args.project, card })),
  );

  register(
    "devops_env_read",
    {
      title: "Read the environment record",
      description:
        "Read the whole [devops environment] <project> record: all environment entries. Returns null when absent.",
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) =>
      call(() => service.devopsEnvRead(context(args), args.project)),
  );

  register(
    "devops_env_set",
    {
      title: "Add or replace an environment entry",
      description:
        "Add or replace one environment entry in the [devops environment] <project> record, keyed by its name. Creates the record card when it does not exist yet — the record is created once and always sits at Done. Writes `### <name> (<type>)`, a plain description line, `#### Connection` (Address, Account) and `#### Notes`, editing the record in place so its other entries and sections survive. Address `local` means the runner machine; otherwise `Connect: ssh <account>@<address>` is derived. name, description, type, address and account are required.",
      inputSchema: boardInput.extend({
        environment: z.object({
          name: z.string().min(1).describe("Unique environment id"),
          description: z.string().min(1).describe("Required: what this environment is for"),
          type: z.enum(["dev", "staging", "prod"]).describe("Required: environment type — dev, staging or prod"),
          address: z.string().min(1).describe("Required: hostname, IP, or `local` for the runner machine"),
          account: z.string().min(1).describe("Required: account on that host (the local account when address is local)"),
          notes: z.string().optional().describe("Anything else worth knowing"),
        }),
      }),
    },
    async (args: z.infer<typeof boardInput> & { environment: any }) =>
      call(() => service.devopsEnvSet(context(args), { project: args.project, environment: args.environment })),
  );

  register(
    "devops_env_delete_record",
    {
      title: "Delete the environment record",
      description:
        "Remove the whole [devops environment] <project> draft from the board. Deletes the entire environment record card.",
      inputSchema: boardInput,
    },
    async (args: z.infer<typeof boardInput>) =>
      call(() => service.devopsEnvDeleteRecord(context(args), { project: args.project })),
  );

  register(
    "devops_env_delete",
    {
      title: "Delete an environment entry",
      description: "Remove one environment entry from the [devops environment] <project> record, keyed by name. The record itself is never deleted.",
      inputSchema: boardInput.extend({ name: z.string().min(1).describe("Environment name to remove") }),
    },
    async (args: z.infer<typeof boardInput> & { name: string }) =>
      call(() => service.devopsEnvDelete(context(args), { project: args.project, name: args.name })),
  );

  register(
    "devops_start_card",
    {
      title: "Start a DevOps card",
      description:
        "Move a card to In progress. Only for a card assigned to the devops account — In progress is the developer's status on their cards. Any source status except Paused. Gated: the project's pad must be read in session and list this card.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.devopsStartCard(context(args), repository, number)),
  );

  register(
    "devops_todo_card",
    {
      title: "Move a card to Todo",
      description:
        "Set a card to Todo. Any card except a Paused one. Gated: the project's pad must be read in session; the card is added to the pad with one item if it is not listed yet.",
      inputSchema: cardInput,
    },
    async ({ repository, number, ...args }: z.infer<typeof cardInput>) =>
      call(() => service.devopsTodoCard(context(args), repository, number)),
  );

  register(
    "devops_review_card",
    {
      title: "Start DevOps review",
      description:
        "Set a card to In review. Any source status except Paused. Gated: the project's pad must be read in session; the card is added to the pad with one item if it is not listed yet.",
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
        "Set a card to Requires followup. Any source status except Paused. Gated: the project's pad must be read in session and list this card. `reason` is optional: given, it is posted as a signed comment.",
      inputSchema: cardInput.extend({ reason: z.string().optional() }),
    },
    async ({ repository, number, reason, ...args }: z.infer<typeof cardInput> & { reason?: string }) =>
      call(() => service.devopsReturnCard(context(args), repository, number, reason)),
  );

  register(
    "devops_complete_card",
    {
      title: "Complete a card",
      description:
        "Close the backing issue as completed and set the card to Done — the ending for finished non-live work. From In progress only when the card is assigned to the devops account. Any other source status except Paused. Gated: the project's pad must be read in session and list this card, and every item of the card ticked — a pad that closed to Done because its items are checked still counts. `note` is optional: given, it is posted as a signed comment. Never for work that is live; use devops_verify_production for that.",
      inputSchema: cardInput.extend({ note: z.string().optional() }),
    },
    async ({ repository, number, note, ...args }: z.infer<typeof cardInput> & { note?: string }) =>
      call(() => service.devopsCompleteCard(context(args), repository, number, note)),
  );

  register(
    "devops_verify_production",
    {
      title: "Verify production",
      description:
        "Close the backing issue as completed and set the card to Production — the ending for work that is live. From In progress only when the card is assigned to the devops account. Any other source status except Paused; a card already at Production is refused. Gated: the project's pad must be read in session and list this card, and every item of the card ticked. `evidence` is optional: given, it is posted as a signed comment.",
      inputSchema: cardInput.extend({ evidence: z.string().optional() }),
    },
    async ({ repository, number, evidence, ...args }: z.infer<typeof cardInput> & { evidence?: string }) =>
      call(() => service.devopsVerifyProduction(context(args), repository, number, evidence)),
  );

  register(
    "devops_reassign_card",
    {
      title: "Reassign a card",
      description:
        'Replace the card\'s single assignee — the previous assignee is removed, not kept. Devops only. Pass repository and number for an issue-backed card, or the exact title for a draft. `assignee` is "self" or a GitHub login that may be assigned in the card\'s repository. Managed devops records are refused. Returns the card and the previous assignee.',
      inputSchema: boardInput.extend({
        repository: z.string().optional().describe("owner/repo of the card; pair with number"),
        number: z.number().int().positive().optional().describe("issue number of the card"),
        title: z.string().min(1).optional().describe("exact title of a draft"),
        assignee: z
          .string()
          .min(1)
          .describe('The new assignee: "self" for your own account, or a GitHub login'),
      }),
    },
    async (
      args: z.infer<typeof boardInput> & {
        repository?: string;
        number?: number;
        title?: string;
        assignee: string;
      },
    ) =>
      call(
        () =>
          service.devopsReassignCard(context(args), {
            ...(args.repository !== undefined ? { repository: args.repository } : {}),
            ...(args.number !== undefined ? { number: args.number } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            assignee: args.assignee,
          }),
      ),
  );

  register(
    "devops_merge_pull_request",
    {
      title: "Merge a pull request",
      description:
        "Merge an open, unmerged pull request into its base branch — normally a developer's topic branch into `dev`, once the review is done. Refuses a pull request targeting `main`: main is a release and is promoted by the operator. `method` defaults to a merge commit.",
      inputSchema: z.object({
        pr_url: z.string().url().describe("Pull request URL, https://github.com/owner/repo/pull/N"),
        method: z
          .enum(["merge", "squash", "rebase"])
          .optional()
          .describe('Merge method: "merge" (default), "squash" or "rebase"'),
      }),
    },
    async ({ pr_url, method }: { pr_url: string; method?: "merge" | "squash" | "rebase" }) =>
      call(() => service.devopsMergePullRequest({ role: "devops", project: "" }, pr_url, method)),
  );
  }
}

export function createServer(service: BoardService): McpServer {
  const server = new McpServer({ name: "agent-board-mcp", version: PACKAGE_VERSION });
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
