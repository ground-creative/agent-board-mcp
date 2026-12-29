import type {
  BoardConfig,
  BoardGateway,
  BoardItem,
  BoardSelector,
  BoardTarget,
  BoardNotification,
  CallContext,
  CardRef,
  PullRequest,
  Role,
  Status,
  Viewer,
} from "./types.js";
import { parsePullRequestUrl, repositoryRef, sameMembers } from "./types.js";
import {
  applyAutoCloseLines,
  bodyChecklistComplete,
  appendDraftMessage,
  isAutoCloseItem,
  parseDraftMessages,
  parseEnvironmentRecord,
  parseScratchpad,
  removeEnvironmentEntry,
  removeScratchpadCard,
  renderDraftMessages,
  renderEnvironmentRecord,
  renderScratchpad,
  replaceDraftMessage,
  scratchpadCardNumbers,
  upsertEnvironmentEntry,
  upsertScratchpadCard,
  type ChecklistItem,
  type DraftMessage,
  type EnvironmentEntry,
  type ScratchpadCard,
} from "./records.js";

export class PolicyError extends Error {}

const SIGNATURE_PATTERN = /(?:^|\n)\n?— (?:developer|devops) \(AI agent\)(?: · [^\s]+)?\s*$/;

/** Last line of everything the server posts: role + authenticated account. */
export function signText(role: Role, login: string, text: string): string {
  const body = text.trimEnd().replace(SIGNATURE_PATTERN, "").trimEnd();
  return `${body}\n\n— ${role} (AI agent) · ${login}`;
}

/** Titles DevOps records carry; the Developer never sees them. */
const DEVOPS_RECORD_PATTERN = /^(?:\[devops (?:scratchpad|environment|routine|host|summary)\] |\[HOST\] )/;

export function isDevopsRecord(title: string): boolean {
  return DEVOPS_RECORD_PATTERN.test(title);
}

/** Statuses that mean the work is over; everything else is still open. */
const FINISHED_STATUSES = new Set<Status>(["Done", "Production"]);

/**
 * A draft has no issue state, so openness is carried by its Status field
 * alone: no status (or any working status) counts as open.
 */
function isFinished(item: BoardItem): boolean {
  return item.status !== null && FINISHED_STATUSES.has(item.status);
}

export type ListStatus = "open" | "finished" | "all";

/** One compact listing row: no bodies, no comments. */
export interface BoardListRow {
  type: "issue" | "draft";
  /** Issue number, or "-" for a draft item. */
  number: number | "-";
  title: string;
  status: Status | "-";
  project: string;
  assignees: string[];
  repository: string;
  url: string;
}

/** One Project value of the board, with its open items and its devops summary body. */
export interface ProjectListRow {
  project: string;
  /** Open items: cards and drafts, never a devops record. */
  open: number;
  /** Items at Done or Production. */
  finished: number;
  /** Open-item counts per status; only statuses with at least one item. */
  byStatus: Partial<Record<Status, number>>;
  /** Newest updatedAt among the project's items, or null when it has none. */
  lastUpdated: string | null;
  /** Body of `[devops summary] <project>`, or "" when no summary record exists. */
  summary: string;
  /** The open items as short rows: no repository, url, body or comments. */
  items: ProjectItemRow[];
}

/** One open item inside a project rollup. */
export interface ProjectItemRow {
  /** Issue number, or "-" for a draft. */
  number: number | "-";
  status: Status | "-";
  assignees: string[];
  title: string;
}

const DEVELOPER_STATUSES = new Set<Status>(["Todo", "In progress", "Waiting"]);
const DEV_ACTIVE = new Set<Status>(["In progress"]);
const DEV_TURN = new Set<Status>(["Todo", "Requires followup", "In progress"]);
const DEVOPS_OWNED = new Set<Status>([
  "In review",
  "Done",
  "Production",
  "Requires followup",
  "Paused",
]);

/** A draft read as a conversation: the item plus its dated, authored sections. */
export interface DraftConversation {
  itemId: string;
  title: string;
  project: string;
  status: Status | null;
  assignees: string[];
  messages: DraftMessage[];
}

export interface BoardService {
  config(): BoardConfig;
  whoami(ctx: CallContext): Promise<{ login: string; role: Role }>;
  triage(ctx: CallContext): Promise<{ cards: BoardItem[]; scratchpads: BoardItem[] }>;
  getCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  listItems(ctx: CallContext, status?: ListStatus): Promise<{ rows: BoardListRow[] }>;
  listProjects(ctx: CallContext): Promise<{ projects: ProjectListRow[] }>;
  listNotifications(ctx: CallContext, repository: string): Promise<{ notifications: BoardNotification[] }>;
  markNotificationRead(ctx: CallContext, repository: string, threadId: string): Promise<{ threadId: string; read: true }>;
  watchRepository(ctx: CallContext, repository: string): Promise<{ repository: string; subscribed: true }>;
  devopsSummarySet(ctx: CallContext, project: string, body: string | null): Promise<{ removed: BoardItem | null; record: BoardItem | null }>;
  developerStartCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  /** Move a card among the Developer's own statuses (Todo, In progress, Waiting). */
  developerSetStatus(ctx: CallContext, repository: string, number: number, status: Status): Promise<BoardItem>;
  developerAskQuestion(ctx: CallContext, repository: string, number: number, question: string): Promise<BoardItem>;
  developerHandoffCard(
    ctx: CallContext,
    repository: string,
    number: number,
    report: string,
    prUrl?: string,
  ): Promise<BoardItem>;
  /** Open a pull request `head` → `dev` in the card's repository, signed. */
  developerOpenPullRequest(ctx: CallContext, repository: string, number: number, input: { title: string; body: string; head: string }): Promise<{ url: string; pr: { url: string; number: number; state: string; merged: boolean; baseRefName: string; headRefName: string } }>;
  /** Merge an open pull request into its base branch (normally `dev`). */
  devopsMergePullRequest(ctx: CallContext, prUrl: string, method?: "merge" | "squash" | "rebase"): Promise<{ url: string; number: number; merged: boolean; baseRefName: string; headRefName: string }>;
  devopsReadScratchpad(ctx: CallContext, project: string): Promise<BoardItem | null>;
  devopsScratchpadSetCard(
    ctx: CallContext,
    input: { project: string; card: number; checklist?: ChecklistItem[]; notes?: string | null },
  ): Promise<BoardItem>;
  devopsScratchpadDeleteCard(ctx: CallContext, input: { project: string; card: number }): Promise<BoardItem>;
  devopsEnvRead(ctx: CallContext, project: string): Promise<BoardItem | null>;
  devopsEnvSet(ctx: CallContext, input: { project: string; environment: EnvironmentEntry }): Promise<BoardItem>;
  devopsEnvDelete(ctx: CallContext, input: { project: string; name: string }): Promise<BoardItem>;
  devopsEnvDeleteRecord(ctx: CallContext, input: { project: string }): Promise<{ removed: BoardItem }>;
  devopsStartCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  devopsTodoCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  devopsReviewCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  devopsReturnCard(ctx: CallContext, repository: string, number: number, reason?: string): Promise<BoardItem>;
  devopsCompleteCard(ctx: CallContext, repository: string, number: number, note?: string): Promise<BoardItem>;
  devopsVerifyProduction(ctx: CallContext, repository: string, number: number, evidence?: string): Promise<BoardItem>;
  createIssueCard(
    ctx: CallContext,
    input: {
      repository: string;
      title: string;
      body: string;
      priority?: string | undefined;
      assignee?: string | undefined;
    },
  ): Promise<BoardItem>;
  createDraftCard(
    ctx: CallContext,
    project: string,
    title: string,
    body: string,
    priority?: string | undefined,
    assignee?: string | undefined,
  ): Promise<BoardItem>;
  setCardPriority(ctx: CallContext, repository: string, number: number, priority: string): Promise<BoardItem>;
  /** Read a draft as its dated, authored sections. */
  draftRead(ctx: CallContext, project: string, title: string): Promise<DraftConversation>;
  /** Append a new message section to a draft and move the status to the other side's turn. */
  draftReply(ctx: CallContext, project: string, title: string, body: string): Promise<DraftConversation>;
  /** Replace the text of one of the caller's own draft sections (by index). */
  draftEditSection(ctx: CallContext, project: string, title: string, index: number, body: string): Promise<DraftConversation>;
  deleteItem(
    ctx: CallContext,
    input: {
      title?: string | undefined;
      repository?: string | undefined;
      number?: number | undefined;
    },
  ): Promise<{ removed: BoardItem; deletedIssue: boolean }>;
  commentCard(ctx: CallContext, repository: string, number: number, body: string): Promise<BoardItem>;
  /** Replace the text of one comment, only when the caller is its author. */
  editComment(ctx: CallContext, repository: string, number: number, commentId: string, body: string): Promise<BoardItem>;
  /** Replace a card's body, only when the caller created the card. */
  editCardBody(ctx: CallContext, repository: string, number: number, body: string): Promise<BoardItem>;
  /** Replace the card's or draft's single assignee. Devops only. */
  devopsReassignCard(
    ctx: CallContext,
    input: {
      repository?: string | undefined;
      number?: number | undefined;
      title?: string | undefined;
      assignee: string;
    },
  ): Promise<{ item: BoardItem; previousAssignee: string | null }>;
}

export class BoardService implements BoardService {
  /** Scratchpad body last handed to this session, keyed by scratchpad item id. */
  private readonly scratchpadReads = new Map<string, string>();

  constructor(
    private readonly gateway: BoardGateway,
    private readonly cfg: BoardConfig,
  ) {}

  config(): BoardConfig {
    return this.cfg;
  }

  private assertDeveloper(ctx: CallContext): void {
    if (ctx.role !== "developer") throw new PolicyError("this tool is available only to the Developer role");
  }

  private assertDevops(ctx: CallContext): void {
    if (ctx.role !== "devops") throw new PolicyError("this tool is available only to the DevOps role");
  }

  /** Resolve the target board, falling back to optional env defaults. */
  private board(selector: BoardSelector): BoardTarget {
    if (!selector.project) {
      throw new PolicyError("project is required: pass one Project value (call board_projects to see them)");
    }
    return this.boardTarget(selector);
  }

  /** The board alone, without needing a Project value (for the Project listing). */
  private boardTarget(selector: { org?: string; projectNumber?: number }): BoardTarget {
    const org = selector.org ?? this.cfg.org;
    const projectNumber = selector.projectNumber ?? this.cfg.projectNumber;
    if (!org) throw new PolicyError("org is required (pass it or set AGENT_BOARD_ORG)");
    if (projectNumber === undefined) {
      throw new PolicyError("projectNumber is required (pass it or set AGENT_BOARD_PROJECT_NUMBER)");
    }
    if (!Number.isInteger(projectNumber) || projectNumber <= 0) {
      throw new PolicyError("projectNumber must be a positive integer");
    }
    return { org, projectNumber };
  }

  /** One item matches one Project value exactly — there is no "all" project. */
  private inScope(item: BoardItem, selector: BoardSelector): boolean {
    return item.project === selector.project;
  }

  private async itemFor(selector: BoardSelector, ref: CardRef): Promise<BoardItem> {
    const target = this.board(selector);
    const item = await this.gateway.getItem(target, ref);
    if (!item) throw new PolicyError(await this.missingCardMessage(target, selector, ref));
    if (!this.inScope(item, selector)) {
      throw new PolicyError(`card ${ref.repository}#${ref.number} is outside project ${selector.project}`);
    }
    return item;
  }

  /** Every Developer card read or write starts with this same ownership check. */
  private async cardForRole(selector: CallContext, ref: CardRef): Promise<BoardItem> {
    const item = await this.itemFor(selector, ref);
    if (selector.role !== "developer") return item;
    const login = (await this.gateway.viewer()).login;
    if (!item.assignees.includes(login)) {
      throw new PolicyError(`card ${ref.repository}#${ref.number} must be assigned to ${login}`);
    }
    return item;
  }

  /**
   * A card that is not on the board has three different causes, and the caller
   * must act differently on each. Never claim an issue does not exist: a
   * 404 for a private repository means absent *or* not permitted.
   */
  private async missingCardMessage(
    target: BoardTarget,
    selector: BoardSelector,
    ref: CardRef,
  ): Promise<string> {
    const issue = await this.gateway.getIssue(ref.repository, ref.number);
    if (issue) {
      return `card ${ref.repository}#${ref.number} exists but is not on board ${target.org}/${target.projectNumber}`;
    }
    return `no issue ${ref.repository}#${ref.number} visible to the authenticated account (it does not exist, it is in a repository this account cannot read, or the repository name is wrong)`;
  }

  private async readBack(
    selector: BoardSelector,
    item: BoardItem,
    expectedStatus: Status,
    beforeAssignees: string[],
    beforeState: "OPEN" | "CLOSED" | undefined,
    expectedComment?: string,
  ): Promise<BoardItem> {
    const ref = repositoryRef(item.repository ?? "", item.number ?? 0);
    const after = await this.itemFor(selector, ref);
    if (after.status !== expectedStatus) {
      throw new PolicyError(`write verification failed: expected status ${expectedStatus}, read ${after.status ?? "empty"}`);
    }
    if (!sameMembers(after.assignees, beforeAssignees)) {
      throw new PolicyError("write verification failed: assignee changed");
    }
    if (beforeState && after.state !== beforeState) {
      throw new PolicyError("write verification failed: issue state changed");
    }
    if (expectedComment !== undefined) {
      const last = after.comments.at(-1);
      if (!last || !last.body.includes(expectedComment)) {
        throw new PolicyError("write verification failed: expected comment was not found");
      }
    }
    return after;
  }

  async whoami(ctx: CallContext): Promise<{ login: string; role: Role }> {
    const viewer = await this.gateway.viewer();
    return { login: viewer.login, role: ctx.role };
  }

  async triage(selector: CallContext): Promise<{ cards: BoardItem[]; scratchpads: BoardItem[] }> {
    const viewer = await this.gateway.viewer();
    const target = this.board(selector);
    const items = await this.gateway.listProjectItems(target);
    await this.assertProjectExists(target, selector.project);
    // The [devops scratchpad] is DevOps's working set; the Developer never gets it.
    const scratchpads =
      selector.role === "devops"
        ? items.filter(
            (item) =>
              item.type === "DRAFT_ISSUE" &&
              item.title.startsWith("[devops scratchpad] ") &&
              item.status !== "Done" &&
              this.inScope(item, selector),
          )
        : [];
    const cards = items.filter((item) => {
      if (!this.inScope(item, selector) || item.status === null) return false;
      if (selector.role === "developer") {
        if (isDevopsRecord(item.title) || !item.assignees.includes(viewer.login)) return false;
        if (item.type === "DRAFT_ISSUE") return item.status === "Requires followup";
        return item.state === "OPEN" && DEV_TURN.has(item.status);
      }
      if (item.type !== "ISSUE" || item.state !== "OPEN") return false;
      // DevOps: cards waiting on a review, plus devops-owned operational work in progress.
      if (item.status === "Waiting" || item.status === "In review") return true;
      return item.status === "In progress" && item.assignees.includes(viewer.login);
    });
    return { cards, scratchpads };
  }

  async getCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    return this.cardForRole(selector, repositoryRef(repository, number));
  }

  async listNotifications(selector: CallContext, repository: string): Promise<{ notifications: BoardNotification[] }> {
    this.assertDeveloperRepository(selector, repository);
    return { notifications: await this.gateway.listNotifications(repository) };
  }

  async markNotificationRead(selector: CallContext, repository: string, threadId: string): Promise<{ threadId: string; read: true }> {
    this.assertDeveloperRepository(selector, repository);
    if (!/^\d+$/.test(threadId)) throw new PolicyError("thread_id must be a positive integer string");
    await this.gateway.markNotificationRead(repository, threadId);
    return { threadId, read: true };
  }

  async watchRepository(selector: CallContext, repository: string): Promise<{ repository: string; subscribed: true }> {
    this.assertDeveloperRepository(selector, repository);
    return this.gateway.watchRepository(repository);
  }

  private assertDeveloperRepository(selector: CallContext, repository: string): void {
    this.assertDeveloper(selector);
    repositoryRef(repository, 1);
  }

  /**
   * Every item in the project, one compact row each — the activity check.
   * Not a role turn: Todo, Paused and Production are all findings here.
   */
  async listItems(selector: CallContext, status: ListStatus = "open"): Promise<{ rows: BoardListRow[] }> {
    const viewer = await this.gateway.viewer();
    const target = this.board(selector);
    const items = await this.gateway.listProjectItems(target);
    await this.assertProjectExists(target, selector.project);
    const rows = items
      .filter((item) => this.inScope(item, selector))
      .filter((item) => (selector.role === "developer" ? this.developerMaySee(item, viewer.login) : true))
      .filter((item) => (status === "all" ? true : isFinished(item) === (status === "finished")))
      .map((item) => this.listRow(item));
    return { rows };
  }

  /** A mistyped Project value must say so, not return an empty list. */
  private async assertProjectExists(target: BoardTarget, project: string): Promise<void> {
    const options = await this.gateway.projectOptions(target);
    if (options.includes(project)) return;
    const known = options.length > 0 ? options.join(", ") : "none";
    throw new PolicyError(
      `project "${project}" is not a Project value on this board — valid values: ${known}`,
    );
  }

  /** The board's Project values, each with its open items, counts and devops summary body. */
  async listProjects(selector: CallContext): Promise<{ projects: ProjectListRow[] }> {
    const target = this.boardTarget(selector);
    const projects = await this.gateway.projectOptions(target);
    const all = await this.gateway.listProjectItems(target);
    const viewer = await this.gateway.viewer();
    const rows = projects.map((project) => {
      const record = all.find(
        (item) =>
          item.type === "DRAFT_ISSUE" &&
          item.title === `[devops summary] ${project}` &&
          item.project === project,
      );
      // Visible work items only: devops records (pad, environment, summary,
      // routine) are machinery, and the Developer sees only its own cards —
      // the same scope as board_list and board_triage.
      const mine = all.filter((item) => {
        if (item.project !== project) return false;
        if (selector.role === "developer") return this.developerMaySee(item, viewer.login);
        return !isDevopsRecord(item.title);
      });
      const openItems = mine.filter((item) => !isFinished(item));
      const byStatus: Partial<Record<Status, number>> = {};
      for (const item of openItems) {
        if (item.status === null) continue;
        byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
      }
      const lastUpdated = mine
        .map((item) => item.updatedAt)
        .filter((value) => Boolean(value))
        .sort()
        .at(-1) ?? null;
      return {
        project,
        open: openItems.length,
        finished: mine.length - openItems.length,
        byStatus,
        lastUpdated,
        summary: selector.role === "devops" ? (record?.body ?? "") : "",
        items: openItems.map((item): ProjectItemRow => {
          const isDraft = item.type === "DRAFT_ISSUE";
          return {
            number: isDraft || item.number === undefined ? "-" : item.number,
            status: item.status ?? "-",
            assignees: item.assignees,
            title: item.title,
          };
        }),
      };
    });
    return { projects: rows };
  }

  /** The Developer sees only their own cards, and never a DevOps record. */
  private developerMaySee(item: BoardItem, login: string): boolean {
    if (isDevopsRecord(item.title)) return false;
    return item.assignees.includes(login);
  }

  private listRow(item: BoardItem): BoardListRow {
    const isDraft = item.type === "DRAFT_ISSUE";
    return {
      type: isDraft ? "draft" : "issue",
      number: isDraft || item.number === undefined ? "-" : item.number,
      title: item.title,
      status: item.status ?? "-",
      project: item.project ?? "-",
      assignees: item.assignees,
      repository: item.repository ?? "-",
      url: item.url ?? "-",
    };
  }

  private async developerItem(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    const item = await this.itemFor(selector, repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("Developer operations require an issue-backed card");
    if (item.state !== "OPEN") throw new PolicyError("card issue is not open");
    const viewer = await this.gateway.viewer();
    if (!item.assignees.includes(viewer.login)) {
      throw new PolicyError(`card ${item.repository}#${item.number} must be assigned to ${viewer.login}`);
    }
    return item;
  }

  private async devopsItem(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    const item = await this.devopsItemAllowClosed(selector, repository, number);
    if (item.state !== "OPEN") throw new PolicyError("card issue is not open");
    return item;
  }

  /** The one case that reaches a closed card: `Done → Production` on a card left at Done. */
  private async devopsItemAllowClosed(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    const item = await this.itemFor(selector, repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("DevOps operations require an issue-backed card");
    if (!item.project) throw new PolicyError("card has no Project value");
    return item;
  }

  /**
   * `In progress` is the developer's status: devops may set it only on a card
   * assigned to the devops account (his own operational work). On any other
   * card devops sets `Todo`, `Requires followup`, `In review` or `Production`.
   */
  private async assertDevopsMaySetInProgress(item: BoardItem): Promise<void> {
    const login = (await this.gateway.viewer()).login;
    if (item.assignees.includes(login)) return;
    const owner = item.assignees.length > 0 ? item.assignees.join(", ") : "nobody";
    throw new PolicyError(
      `card #${item.number ?? "?"} is assigned to ${owner} — In progress is the developer's status; review it with devops_review_card instead`,
    );
  }

  private assertDevStatus(item: BoardItem, allowed: Set<Status>): void {
    if (item.status === null || !allowed.has(item.status)) {
      const now = item.status ?? "unset";
      const list = [...allowed].join(", ");
      const hint =
        item.status === "Waiting"
          ? " — Waiting is the Reviewer's turn; devops moves it to Todo with devops_todo_card first"
          : "";
      throw new PolicyError(`card is at ${now} and cannot make this Developer transition (needs ${list})${hint}`);
    }
  }

  /**
   * Move a card among the Developer's own statuses: `Todo`, `In progress`,
   * `Waiting`. The source must be a status that is the Developer's turn
   * (`Todo`, `Requires followup`, `In progress`) — the Developer cannot pull a
   * card back from DevOps's turn. Setting `In progress` enforces the one
   * active card rule; no comment is posted (the handover tools are the
   * documented path to `Waiting` with a comment).
   */
  /** Throws when another of the developer's cards is already In progress. */
  private async assertNoOtherActiveCard(selector: CallContext, item: BoardItem): Promise<void> {
    const viewer = await this.gateway.viewer();
    const active = (await this.gateway.listProjectItems(this.board(selector))).find(
      (candidate) =>
        candidate.type === "ISSUE" &&
        candidate.state === "OPEN" &&
        this.inScope(candidate, selector) &&
        candidate.assignees.includes(viewer.login) &&
        candidate.status !== null &&
        DEV_ACTIVE.has(candidate.status) &&
        !(candidate.repository === item.repository && candidate.number === item.number),
    );
    if (active) {
      throw new PolicyError(
        `one active Developer card is allowed; card ${active.repository}#${active.number} is already In progress`,
      );
    }
  }

  async developerSetStatus(
    selector: CallContext,
    repository: string,
    number: number,
    status: Status,
  ): Promise<BoardItem> {
    this.assertDeveloper(selector);
    if (!DEVELOPER_STATUSES.has(status)) {
      throw new PolicyError(
        `status ${status} is not a Developer status — allowed: ${[...DEVELOPER_STATUSES].join(", ")}`,
      );
    }
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, DEV_TURN);
    if (status === "In progress") await this.assertNoOtherActiveCard(selector, item);
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, status);
    return this.readBack(selector, item, status, before, beforeState);
  }

  async developerStartCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, new Set(["Todo", "Requires followup"]));
    await this.assertNoOtherActiveCard(selector, item);
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, "In progress");
    return this.readBack(selector, item, "In progress", before, beforeState);
  }

  async developerAskQuestion(selector: CallContext, repository: string, number: number, question: string): Promise<BoardItem> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, new Set(["In progress", "Requires followup", "Todo"]));
    const text = question.trim();
    if (!text) throw new PolicyError("question is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, signText("developer", viewer.login, text));
    await this.gateway.updateStatus(this.board(selector), item, "Waiting");
    return this.readBack(selector, item, "Waiting", before, beforeState, text);
  }

  async developerHandoffCard(
    selector: CallContext,
    repository: string,
    number: number,
    report: string,
    prUrl?: string,
  ): Promise<BoardItem> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, new Set(["In progress"]));
    const text = report.trim();
    if (!text) throw new PolicyError("completion report is required");
    const before = [...item.assignees];
    const beforeState = item.state;
    const viewer = await this.gateway.viewer();
    // A pull request is the review-first path; ordinary documented work is
    // pushed straight to dev, so the handover works without one.
    let comment = text;
    if (prUrl !== undefined && prUrl.trim() !== "") {
      const prRef = parsePullRequestUrl(prUrl);
      if (prRef.repository !== item.repository) {
        throw new PolicyError("pull request repository does not match the card");
      }
      const pr = await this.gateway.getPullRequest(prUrl);
      if (pr.state !== "OPEN" || pr.merged) {
        throw new PolicyError("pull request must be open and unmerged for Developer handoff");
      }
      if (pr.baseRefName !== "dev") {
        throw new PolicyError(`pull request must target dev, got ${pr.baseRefName}`);
      }
      comment = `${text}\n\nPull request: ${pr.url}`;
    }
    await this.gateway.addComment(item, signText("developer", viewer.login, comment));
    await this.gateway.updateStatus(this.board(selector), item, "Waiting");
    return this.readBack(selector, item, "Waiting", before, beforeState, text);
  }

  private scratchpadTitle(project: string): string {
    return `[devops scratchpad] ${project}`;
  }

  /**
   * Open the pull request for a card: the developer's handover. `head` is the
   * topic branch, `base` is always `dev` (never `main`). The description is
   * signed like everything else the server posts, and the card is named in it.
   */
  async developerOpenPullRequest(
    selector: CallContext,
    repository: string,
    number: number,
    input: { title: string; body: string; head: string },
  ): Promise<{ url: string; pr: Pick<PullRequest, "url" | "number" | "state" | "merged" | "baseRefName" | "headRefName"> }> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    if (!input.title.trim()) throw new PolicyError("pull request title is required");
    if (!input.body.trim()) throw new PolicyError("pull request body is required");
    const head = input.head.trim();
    if (!head) throw new PolicyError("branch name (head) is required");
    if (head === "dev" || head === "main") {
      throw new PolicyError(`a pull request topic branch cannot be ${head}`);
    }
    const viewer = await this.gateway.viewer();
    const body = signText(
      "developer",
      viewer.login,
      `${input.body.trim()}\n\nCard: ${item.repository}#${item.number} ${item.title}`,
    );
    const url = await this.gateway.createPullRequest({
      repository: item.repository ?? repository,
      head,
      base: "dev",
      title: input.title.trim(),
      body,
    });
    const pr = await this.gateway.getPullRequest(url);
    if (pr.baseRefName !== "dev") {
      throw new PolicyError(`pull request must target dev, got ${pr.baseRefName}`);
    }
    return { url: pr.url, pr };
  }

  /**
   * Merge the developer's pull request into `dev` — devops's step when a review
   * is done. `main` is a release and is never merged here; the PR must be open
   * and unmerged and target a branch other than `main`.
   */
  async devopsMergePullRequest(
    selector: CallContext,
    prUrl: string,
    method: "merge" | "squash" | "rebase" = "merge",
  ): Promise<Pick<PullRequest, "url" | "number" | "merged" | "baseRefName" | "headRefName">> {
    this.assertDevops(selector);
    const ref = parsePullRequestUrl(prUrl);
    const pr = await this.gateway.getPullRequest(prUrl);
    if (pr.state !== "OPEN" || pr.merged) {
      throw new PolicyError("pull request must be open and unmerged to merge");
    }
    if (pr.baseRefName === "main") {
      throw new PolicyError(
        "refusing to merge into main — main is a release and is promoted by the operator",
      );
    }
    const merged = await this.gateway.mergePullRequest(prUrl, method);
    return {
      url: merged.url,
      number: merged.number,
      merged: merged.merged,
      baseRefName: merged.baseRefName,
      headRefName: merged.headRefName,
    };
  }

  /** Every DevOps scratchpad draft in the project — a project can hold finished ones too. */
  private scratchpadsIn(items: BoardItem[], project: string): BoardItem[] {
    if (!project) throw new PolicyError("project is required to find the DevOps scratchpad");
    return items.filter(
      (item) =>
        item.type === "DRAFT_ISSUE" &&
        item.project === project &&
        item.title.startsWith("[devops scratchpad] "),
    );
  }

  /** The pad holding current work: In progress or Todo. Used when opening a new pad. */
  private activeScratchpadIn(items: BoardItem[], project: string): BoardItem | undefined {
    const active = this.scratchpadsIn(items, project).filter(
      (item) => item.status === "In progress" || item.status === "Todo",
    );
    if (active.length > 1) {
      throw new PolicyError(`more than one active DevOps scratchpad exists for ${project}`);
    }
    return active[0];
  }

  /**
   * The project's current pad: the active one when there is one, else the most
   * recently updated pad. A closed (Done) pad is still the pad for its cards —
   * pads are per working set, not one per project.
   */
  private currentScratchpadIn(items: BoardItem[], project: string): BoardItem | undefined {
    const pads = this.scratchpadsIn(items, project);
    const active = this.activeScratchpadIn(items, project);
    if (active) return active;
    return [...pads].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0];
  }

  private async currentScratchpad(selector: CallContext, project: string): Promise<BoardItem | undefined> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    return this.currentScratchpadIn(items, project);
  }

  async devopsReadScratchpad(selector: CallContext, project: string): Promise<BoardItem | null> {
    this.assertDevops(selector);
    const pad = await this.currentScratchpad(selector, project);
    if (!pad) return null;
    this.scratchpadReads.set(pad.itemId, pad.body);
    return pad;
  }

  /** Target statuses whose write requires the card to be in the project scratchpad. */
  private isGatedStatus(status: Status): boolean {
    return (
      status === "Todo" ||
      status === "In progress" ||
      status === "In review" ||
      status === "Requires followup" ||
      status === "Done" ||
      status === "Production"
    );
  }

  /** Working statuses: the gate adds the card's pad entry when it is missing. */
  private static readonly GATE_ADDS_ENTRY = new Set<Status>([
    "Todo",
    "In progress",
    "In review",
    "Requires followup",
  ]);

  /**
   * Status-set gate for every devops status write — Todo, In progress, In review,
   * Requires followup, Done, Production. The developer's own transitions never
   * call it.
   *
   * The pad must exist, have been read in this session, and be unchanged since
   * that read. When the card is not listed:
   *  - a working status (Todo, In progress, In review, Requires followup) gets its
   *    pad entry added by the gate;
   *  - a final status (Done, Production) is refused.
   *
   * A final status also requires every one of the card's own items to be ticked;
   * only the server's auto-close line is ignored. The server ticks that line when
   * the card reaches Done or Production.
   */
  private async assertStatusGate(selector: CallContext, item: BoardItem, target: Status): Promise<void> {
    if (!this.isGatedStatus(target)) return;
    if (item.type !== "ISSUE") return; // drafts are exempt
    const items = await this.gateway.listProjectItems(this.board(selector));
    const project = item.project ?? "";
    const pad = this.currentScratchpadIn(items, project);
    if (pad) {
      const login = (await this.gateway.viewer()).login;
      if (!pad.assignees.includes(login)) {
        throw new PolicyError(`scratchpad ${pad.title} is not assigned to ${login}`);
      }
      const read = this.scratchpadReads.get(pad.itemId);
      if (read === undefined) {
        throw new PolicyError(
          `read the scratchpad for ${project} with devops_read_scratchpad before changing a card`,
        );
      }
      if (read !== pad.body) {
        throw new PolicyError(
          `scratchpad for ${project} changed since it was last read — call devops_read_scratchpad again`,
        );
      }
    }
    const listed = pad ? scratchpadCardNumbers(pad.body) : new Set<number>();
    const isListed = item.number !== undefined && listed.has(item.number);
    if (!isListed) {
      if (!BoardService.GATE_ADDS_ENTRY.has(target)) {
        throw new PolicyError(
          pad
            ? `card #${item.number ?? "?"} is not in the scratchpad for ${project} — add it with devops_scratchpad_set_card before setting ${target}`
            : `no scratchpad for ${project} — add card #${item.number ?? "?"} with devops_scratchpad_set_card before setting ${target}`,
        );
      }
      const entry: ScratchpadCard = {
        card: item.number ?? 0,
        title: item.title,
        checklist: [
          {
            text: `Card #${item.number ?? "?"} set to ${target} — record the outcome on the card.`,
            checked: false,
          },
        ],
      };
      const body = pad ? upsertScratchpadCard(pad.body, entry) : renderScratchpad([entry]);
      await this.writeScratchpadBody(selector, project, pad, body);
      return;
    }
    if (target === "Done" || target === "Production") {
      const entry = parseScratchpad(pad!.body).find((card) => card.card === item.number);
      const open = (entry?.checklist ?? []).filter(
        (line) => !isAutoCloseItem(line.text, item.number ?? 0) && !line.checked,
      );
      if (open.length > 0) {
        throw new PolicyError(
          `card #${item.number} still has ${open.length} unchecked item(s) in the scratchpad for ${project} — tick them with devops_scratchpad_set_card before setting ${target}`,
        );
      }
    }
  }

  /** Pad status is derived, never passed: Done once every checkbox is checked, else In progress. Paused stays as the operator set it. */
  private padStatusFor(body: string, current: Status | null): Status | null {
    if (current === "Paused") return null;
    return bodyChecklistComplete(body) ? "Done" : "In progress";
  }

  /** Unique pad title for a new active working set: base title, or dated when a finished pad already took it. */
  private newScratchpadTitle(items: BoardItem[], project: string): string {
    const base = this.scratchpadTitle(project);
    const taken = new Set(items.filter((item) => item.type === "DRAFT_ISSUE").map((item) => item.title));
    if (!taken.has(base)) return base;
    const dated = `${base} ${new Date().toISOString().slice(0, 10)}`;
    if (!taken.has(dated)) return dated;
    let n = 2;
    while (taken.has(`${dated} (${n})`)) n += 1;
    return `${dated} (${n})`;
  }

  /** Any issue-backed card of the project — open or closed — for a pad entry. */
  private cardFor(project: string, number: number, items: BoardItem[]): BoardItem {
    const card = items.find(
      (item) =>
        item.type === "ISSUE" &&
        item.project === project &&
        item.number === number,
    );
    if (!card) {
      throw new PolicyError(`card #${number} is not a card of project ${project}`);
    }
    return card;
  }

  private async writeScratchpadBody(
    selector: CallContext,
    project: string,
    pad: BoardItem | undefined,
    body: string,
  ): Promise<BoardItem> {
    // A pad is card sections and nothing else: rebuild it from the card blocks
    // so prose, stray headings and the old signature can never survive a write.
    const canonical = renderScratchpad(parseScratchpad(body));
    // The auto-close line is the server's: re-stamp it from the cards' real
    // status before anything is compared or written.
    const stamped = await this.stampAutoCloseLines(selector, project, canonical);
    const viewer = await this.gateway.viewer();
    const signed = signText("devops", viewer.login, stamped);
    const target = this.board(selector);
    const status = this.padStatusFor(signed, pad?.status ?? null);
    if (!pad) {
      // Creating the pad draft because a card entry is being added.
      const title = this.newScratchpadTitle(await this.gateway.listProjectItems(target), project);
      const created = await this.gateway.createDraftOnBoard(target, {
        title,
        body: signed,
        assigneeIds: [viewer.id],
      });
      const item: BoardItem = {
        itemId: created.itemId,
        contentId: created.contentId,
        type: "DRAFT_ISSUE",
        title,
        body: signed,
        status: status ?? "In progress",
        project,
        assignees: [viewer.login],
        updatedAt: "",
        comments: [],
      };
      await this.gateway.setFieldValue(target, item, "Project", project);
      await this.gateway.updateStatus(target, item, status ?? "In progress");
      const landed = await this.findDraftByTitleEventually(selector, title);
      if (landed.body !== signed) {
        await this.gateway.updateDraftBody(landed, signed);
      }
      const final = await this.findDraftByTitleEventually(selector, title);
      this.scratchpadReads.set(final.itemId, final.body);
      return final;
    }
    const before = [...pad.assignees];
    await this.gateway.updateDraftBody(pad, signed);
    let after = await this.itemForDraft(selector, pad);
    if (!sameMembers(after.assignees, before)) {
      throw new PolicyError("write verification failed: scratchpad assignee changed");
    }
    if (after.body !== signed) {
      throw new PolicyError("write verification failed: scratchpad body was not stored");
    }
    if (status !== null && after.status !== status) {
      await this.gateway.updateStatus(target, after, status);
      after = await this.itemForDraft(selector, pad);
      if (after.status !== status) {
        throw new PolicyError(
          `write verification failed: scratchpad status is ${after.status ?? "empty"}, expected ${status}`,
        );
      }
    }
    this.scratchpadReads.set(after.itemId, after.body);
    return after;
  }

  async devopsScratchpadSetCard(
    selector: CallContext,
    input: { project: string; card: number; checklist?: ChecklistItem[] },
  ): Promise<BoardItem> {
    this.assertDevops(selector);
    const project = input.project;
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    if (!Number.isInteger(input.card) || input.card <= 0) throw new PolicyError("card number is required");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const cardItem = this.cardFor(project, input.card, items);
    const checklist = input.checklist ?? [];
    if (checklist.length === 0) {
      throw new PolicyError("checklist is required — a card entry needs at least one item");
    }
    const existing = this.activeScratchpadIn(items, project);
    const entry: ScratchpadCard = {
      card: input.card,
      title: cardItem.title,
      checklist,
    };
    const body = existing
      ? upsertScratchpadCard(existing.body, entry)
      : renderScratchpad([entry]);
    return this.writeScratchpadBody(selector, project, existing, body);
  }

  async devopsScratchpadDeleteCard(selector: CallContext, input: { project: string; card: number }): Promise<BoardItem> {
    this.assertDevops(selector);
    const project = input.project;
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const existing = this.currentScratchpadIn(items, project);
    if (!existing) throw new PolicyError(`no scratchpad exists for ${project}`);
    const listed = scratchpadCardNumbers(existing.body);
    if (!listed.has(input.card)) {
      throw new PolicyError(`card #${input.card} is not in the scratchpad for ${project}`);
    }
    const body = removeScratchpadCard(existing.body, input.card);
    return this.writeScratchpadBody(selector, project, existing, body);
  }

  private environmentTitle(project: string): string {
    return `[devops environment] ${project}`;
  }

  private environmentIn(items: BoardItem[], key: string, project: string): BoardItem | undefined {
    const title = this.environmentTitle(key);
    const matches = items.filter(
      (item) => item.type === "DRAFT_ISSUE" && item.title === title && item.project === project,
    );
    if (matches.length > 1) throw new PolicyError(`more than one environment record exists for ${key}`);
    return matches[0];
  }

  async devopsEnvRead(selector: CallContext, project: string): Promise<BoardItem | null> {
    this.assertDevops(selector);
    const items = await this.gateway.listProjectItems(this.board(selector));
    const key = project;
    return this.environmentIn(items, key, key) ?? null;
  }

  private async writeEnvironmentBody(
    selector: CallContext,
    key: string,
    project: string,
    record: BoardItem | undefined,
    body: string,
  ): Promise<BoardItem> {
    const viewer = await this.gateway.viewer();
    const signed = signText("devops", viewer.login, body);
    const target = this.board(selector);
    if (!record) {
      const created = await this.gateway.createDraftOnBoard(target, {
        title: this.environmentTitle(key),
        body: signed,
        assigneeIds: [viewer.id],
      });
      const item: BoardItem = {
        itemId: created.itemId,
        contentId: created.contentId,
        type: "DRAFT_ISSUE",
        title: this.environmentTitle(key),
        body: signed,
        status: "Done",
        project,
        assignees: [viewer.login],
        updatedAt: "",
        comments: [],
      };
      await this.gateway.setFieldValue(target, item, "Project", project);
      await this.gateway.updateStatus(target, item, "Done");
      const createdRecord = await this.findDraftByTitleEventually(selector, this.environmentTitle(key));
      if (createdRecord.status !== "Done") {
        await this.gateway.updateStatus(target, createdRecord, "Done");
      }
      return this.findDraftByTitleEventually(selector, this.environmentTitle(key));
    }
    await this.gateway.updateDraftBody(record, signed);
    const after = await this.findDraftByTitleEventually(selector, this.environmentTitle(key));
    if (after.body !== signed) {
      throw new PolicyError("write verification failed: environment record body was not stored");
    }
    // The environment record is a standing record: always Done, so it stays out of the active views.
    if (after.status !== "Done") {
      await this.gateway.updateStatus(target, after, "Done");
      return this.findDraftByTitleEventually(selector, this.environmentTitle(key));
    }
    return after;
  }

  private async requireEnvironmentRecord(selector: CallContext, project: string): Promise<BoardItem> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const record = this.environmentIn(items, project, project);
    if (!record) {
      throw new PolicyError(`no environment record for ${project} — add an entry with devops_env_set`);
    }
    return record;
  }

  async devopsEnvSet(
    selector: CallContext,
    input: { project: string; environment: EnvironmentEntry },
  ): Promise<BoardItem> {
    this.assertDevops(selector);
    const project = input.project;
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const record = this.environmentIn(items, project, project);
    const name = input.environment.name?.trim();
    if (!name) throw new PolicyError("environment name is required");
    if (!input.environment.description?.trim()) {
      throw new PolicyError("environment description is required — what this environment is for");
    }
    if (!input.environment.type) throw new PolicyError("environment type is required (dev, staging or prod)");
    if (!input.environment.address?.trim()) throw new PolicyError("environment address is required (use `local` or a hostname/IP)");
    if (!input.environment.account?.trim()) throw new PolicyError("environment account is required");
    const entry: EnvironmentEntry = { ...input.environment, name };
    const body = record ? upsertEnvironmentEntry(record.body, entry) : renderEnvironmentRecord({ environments: [entry] });
    return this.writeEnvironmentBody(selector, project, project, record, body);
  }

  async devopsEnvDeleteRecord(selector: CallContext, input: { project: string }): Promise<{ removed: BoardItem }> {
    this.assertDevops(selector);
    const project = input.project;
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const record = this.environmentIn(items, project, project);
    if (!record) throw new PolicyError(`no environment record for ${project}`);
    await this.gateway.deleteBoardItem(this.board(selector), record.itemId);
    const after = await this.gateway.listProjectItems(this.board(selector));
    if (this.environmentIn(after, project, project)) {
      throw new PolicyError("write verification failed: the environment record is still on the board");
    }
    return { removed: record };
  }

  /**
   * Remove one environment entry. Removing the LAST entry removes the whole
   * record card — an environment record with no environments is a dead card.
   */
  async devopsEnvDelete(selector: CallContext, input: { project: string; name: string }): Promise<BoardItem> {
    this.assertDevops(selector);
    const project = input.project;
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    const record = await this.requireEnvironmentRecord(selector, project);
    const listed = new Set(parseEnvironmentRecord(record.body).environments.map((e) => e.name));
    if (!listed.has(input.name)) {
      throw new PolicyError(`environment ${input.name} is not listed in the record for ${project}`);
    }
    const body = removeEnvironmentEntry(record.body, input.name);
    if (parseEnvironmentRecord(body).environments.length === 0) {
      // Removing the last entry left no MCP-managed entry: the record card is dead.
      await this.devopsEnvDeleteRecord(selector, { project });
      return record;
    }
    return this.writeEnvironmentBody(selector, project, project, record, body);
  }

  /**
   * Write or delete the project's summary record. A non-empty body creates the
   * `[devops summary] <project>` draft when absent or replaces its body; null
   * (or an empty body) deletes the record — no summary is an empty field in
   * `board_projects`, not an empty card.
   */
  async devopsSummarySet(
    selector: CallContext,
    project: string,
    body: string | null,
  ): Promise<{ removed: BoardItem | null; record: BoardItem | null }> {
    this.assertDevops(selector);
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    const target = this.board(selector);
    const title = `[devops summary] ${project}`;
    const items = await this.gateway.listProjectItems(target);
    const existing = items.filter(
      (item) => item.type === "DRAFT_ISSUE" && item.title === title && item.project === project,
    );
    if (existing.length > 1) throw new PolicyError(`more than one summary record exists for ${project}`);
    const record = existing[0];
    if (body === null || body.trim() === "") {
      if (!record) throw new PolicyError(`no summary record for ${project}`);
      await this.gateway.deleteBoardItem(target, record.itemId);
      const after = await this.gateway.listProjectItems(target);
      if (after.some((item) => item.type === "DRAFT_ISSUE" && item.title === title && item.project === project)) {
        throw new PolicyError("write verification failed: the summary record is still on the board");
      }
      return { removed: record, record: null };
    }
    const viewer = await this.gateway.viewer();
    const signed = signText("devops", viewer.login, body);
    if (!record) {
      const created = await this.gateway.createDraftOnBoard(target, {
        title,
        body: signed,
        assigneeIds: [viewer.id],
      });
      const item: BoardItem = {
        itemId: created.itemId,
        contentId: created.contentId,
        type: "DRAFT_ISSUE",
        title,
        body: signed,
        status: "Done",
        project,
        assignees: [viewer.login],
        updatedAt: "",
        comments: [],
      };
      await this.gateway.setFieldValue(target, item, "Project", project);
      await this.gateway.updateStatus(target, item, "Done");
      const createdRecord = await this.findDraftByTitleEventually(selector, title);
      if (createdRecord.status !== "Done") {
        await this.gateway.updateStatus(target, createdRecord, "Done");
      }
      return { removed: null, record: await this.findDraftByTitleEventually(selector, title) };
    }
    await this.gateway.updateDraftBody(record, signed);
    const after = await this.findDraftByTitleEventually(selector, title);
    if (after.body !== signed) {
      throw new PolicyError("write verification failed: summary record body was not stored");
    }
    if (after.status !== "Done") {
      await this.gateway.updateStatus(target, after, "Done");
      return { removed: null, record: await this.findDraftByTitleEventually(selector, title) };
    }
    return { removed: null, record: after };
  }

  private async devopsTransitionItem(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDevops(selector);
    const item = await this.devopsItem(selector, repository, number);
    if (item.state !== "OPEN") throw new PolicyError("card issue is not open");
    if (item.status === null) throw new PolicyError("card status is empty");
    if (!item.project) throw new PolicyError("card has no Project value");
    return item;
  }

  /**
   * A card reaching Done or Production is complete, so its backing issue closes as
   * completed. Close first, then set the status: GitHub's built-in "item closed"
   * workflow sets the card to Done on close, which would otherwise overwrite a
   * Production status. Set the status after the close so it survives.
   */
  private async completeCard(
    selector: CallContext,
    item: BoardItem,
    status: "Done" | "Production",
  ): Promise<BoardItem> {
    const before = [...item.assignees];
    if (item.state === "OPEN") await this.gateway.closeIssue(item, "completed");
    await this.gateway.updateStatus(this.board(selector), item, status);
    const after = await this.itemFor(selector, repositoryRef(item.repository ?? "", item.number ?? 0));
    if (after.status !== status) {
      throw new PolicyError(`write verification failed: expected status ${status}, read ${after.status ?? "empty"}`);
    }
    if (after.state !== "CLOSED") {
      throw new PolicyError("write verification failed: issue was not closed");
    }
    if (!sameMembers(after.assignees, before)) {
      throw new PolicyError("write verification failed: assignee changed");
    }
    return after;
  }

  /** DevOps sets any status except `Paused` and `In progress` on a card that is not his own. */
  private assertNotPaused(item: BoardItem, target: Status): void {
    if (item.status === "Paused") {
      throw new PolicyError(`card is Paused — Paused is the operator's status; set ${target} is refused`);
    }
  }

  /** DevOps starts work on a card: `In progress`, only on his own cards. */
  async devopsStartCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "In progress");
    await this.assertDevopsMaySetInProgress(item);
    await this.assertStatusGate(selector, item, "In progress");
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, "In progress");
    return this.readBack(selector, item, "In progress", before, beforeState);
  }

  /** Set a card to `Todo`. Any card except a Paused one. */
  async devopsTodoCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "Todo");
    await this.assertStatusGate(selector, item, "Todo");
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, "Todo");
    return this.readBack(selector, item, "Todo", before, beforeState);
  }

  async devopsReviewCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "In review");
    await this.assertStatusGate(selector, item, "In review");
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, "In review");
    return this.readBack(selector, item, "In review", before, beforeState);
  }

  async devopsReturnCard(selector: CallContext, repository: string, number: number, reason?: string): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "Requires followup");
    await this.assertStatusGate(selector, item, "Requires followup");
    const text = (reason ?? "").trim();
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    if (text) await this.gateway.addComment(item, signText("devops", viewer.login, text));
    await this.gateway.updateStatus(this.board(selector), item, "Requires followup");
    return this.readBack(selector, item, "Requires followup", before, beforeState, text || undefined);
  }

  async devopsCompleteCard(selector: CallContext, repository: string, number: number, note?: string): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "Done");
    if (item.status === "In progress") await this.assertDevopsMaySetInProgress(item);
    await this.assertStatusGate(selector, item, "Done");
    const text = (note ?? "").trim();
    const viewer = await this.gateway.viewer();
    if (text) await this.gateway.addComment(item, signText("devops", viewer.login, text));
    const completed = await this.completeCard(selector, item, "Done");
    await this.tickCardOnPad(selector, item.project ?? "", item.number);
    return completed;
  }

  async devopsVerifyProduction(selector: CallContext, repository: string, number: number, evidence?: string): Promise<BoardItem> {
    this.assertDevops(selector);
    const ref = repositoryRef(repository, number);
    const item = await this.devopsItemAllowClosed(selector, ref.repository, ref.number);
    this.assertNotPaused(item, "Production");
    if (item.status === "Production") throw new PolicyError("card is already Production");
    if (item.status === "In progress") await this.assertDevopsMaySetInProgress(item);
    await this.assertStatusGate(selector, item, "Production");
    const text = (evidence ?? "").trim();
    const viewer = await this.gateway.viewer();
    if (text) await this.gateway.addComment(item, signText("devops", viewer.login, text));
    const completed = await this.completeCard(selector, item, "Production");
    await this.tickCardOnPad(selector, item.project ?? "", item.number);
    return completed;
  }

  /**
   * A card that just reached its final status closes its pad entry: refresh the
   * pad so the server-owned auto-close line flips. The caller's own items are
   * never touched — the gate already required them ticked before the status was
   * allowed to move.
   */
  private async tickCardOnPad(selector: CallContext, project: string, number: number | undefined): Promise<void> {
    if (!project || number === undefined) return;
    const items = await this.gateway.listProjectItems(this.board(selector));
    const pad = this.currentScratchpadIn(items, project);
    if (!pad) return;
    const stamped = await this.stampAutoCloseLines(selector, project, pad.body);
    if (stamped === pad.body) return;
    await this.writeScratchpadBody(selector, project, pad, stamped);
  }

  /**
   * A deleted card must not stay on the pad: drop its entry from the project's
   * current pad, if the pad lists it. The pad's status is re-derived by the
   * normal pad write, so removing the last card closes it.
   */
  private async removeCardFromPad(selector: CallContext, project: string, number: number | undefined): Promise<void> {
    if (!project || number === undefined) return;
    const items = await this.gateway.listProjectItems(this.board(selector));
    const pad = this.currentScratchpadIn(items, project);
    if (!pad) return;
    if (!scratchpadCardNumbers(pad.body).has(number)) return;
    const body = removeScratchpadCard(pad.body, number);
    if (parseScratchpad(body).length === 0) {
      // The deleted card was the pad's only entry: the pad would be an empty card.
      await this.gateway.deleteBoardItem(this.board(selector), pad.itemId);
      return;
    }
    await this.writeScratchpadBody(selector, project, pad, body);
  }

  /** Re-stamp every card's auto-close line from its real board status. */
  private async stampAutoCloseLines(selector: CallContext, project: string, body: string): Promise<string> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const final = (card: number): boolean => {
      const item = items.find(
        (candidate) => candidate.type === "ISSUE" && candidate.project === project && candidate.number === card,
      );
      if (!item || item.status === null) return false;
      return item.status === "Done" || item.status === "Production";
    };
    return applyAutoCloseLines(body, final);
  }

  /**
   * Resolve who a new card belongs to. The assignee is required — `self` means
   * the authenticated account, any other value is a GitHub login. A developer
   * may only ever assign to itself; devops may assign to itself or to another
   * account, which must be one of the repository's assignable users.
   */
  private async resolveAssignee(
    selector: CallContext,
    viewer: Viewer,
    login: string | undefined,
    repository: string | undefined,
  ): Promise<{ login: string; id: string }> {
    const wanted = (login ?? "").trim();
    if (!wanted) {
      throw new PolicyError(
        `assignee is required: pass "self" for your own account (${viewer.login}) or the GitHub login the work belongs to`,
      );
    }
    if (wanted === "self" || wanted === viewer.login) return { login: viewer.login, id: viewer.id };
    if (selector.role === "developer") {
      throw new PolicyError(
        `a developer may assign a card only to itself (${viewer.login}); got ${wanted}`,
      );
    }
    if (repository !== undefined) {
      const assignable = await this.gateway.assignableUsers(repository);
      if (!assignable.includes(wanted)) {
        throw new PolicyError(
          assignable.length === 0
            ? `${wanted} cannot be assigned in ${repository} — no assignable users are visible there`
            : `${wanted} cannot be assigned in ${repository} — assignable: ${assignable.join(", ")}`,
        );
      }
    }
    const user = await this.gateway.resolveUser(wanted);
    if (!user) throw new PolicyError(`GitHub user ${wanted} was not found`);
    return user;
  }

  /**
   * The status a new card lands at: devops creates a card for the developer's
   * queue (`Todo`) and a draft as a question to the developer
   * (`Requires followup`, the developer's turn); the developer creates at
   * `Waiting` — a handover to devops.
   */
  private newCardStatus(role: Role, kind: "card" | "draft" = "card"): Status {
    if (role === "developer") return "Waiting";
    return kind === "draft" ? "Requires followup" : "Todo";
  }

  async createIssueCard(
    selector: CallContext,
    input: {
      repository: string;
      title: string;
      body: string;
      priority?: string | undefined;
      assignee?: string | undefined;
    },
  ): Promise<BoardItem> {
    if (!input.title.trim()) throw new PolicyError("card title is required");
    if (!input.body.trim()) throw new PolicyError("card body is required");
    const target = this.board(selector);
    const viewer = await this.gateway.viewer();
    const assignee = await this.resolveAssignee(selector, viewer, input.assignee, input.repository);
    const createdStatus = this.newCardStatus(selector.role);
    const signedBody = signText(selector.role, viewer.login, input.body);
    const created = await this.gateway.createIssue({
      repository: input.repository,
      title: input.title.trim(),
      body: signedBody,
    });
    let itemId: string | undefined;
    try {
      itemId = await this.gateway.addIssueToBoard(target, created.contentId);
      const item: BoardItem = {
        itemId,
        contentId: created.contentId,
        type: "ISSUE",
        repository: input.repository,
        number: created.number,
        title: input.title.trim(),
        body: signedBody,
        url: created.url,
        state: "OPEN",
        status: createdStatus,
        project: null,
        assignees: [assignee.login],
        updatedAt: "",
        comments: [],
      };
      await this.gateway.setFieldValue(target, item, "Project", selector.project);
      if (input.priority) await this.gateway.setFieldValue(target, item, "Priority", input.priority);
      await this.gateway.updateStatus(target, item, createdStatus);
      await this.gateway.assignIssue(created.contentId, [assignee.login]);
      const after = await this.reconcileStatus(
        target,
        selector,
        { repository: input.repository, number: created.number },
        createdStatus,
      );
      if (after.project !== selector.project) {
        throw new PolicyError(
          `write verification failed: expected project ${selector.project}, read ${after.project ?? "empty"}`,
        );
      }
      if (after.status !== createdStatus) {
        throw new PolicyError(
          `write verification failed: expected status ${createdStatus}, read ${after.status ?? "empty"}`,
        );
      }
      if (!after.assignees.includes(assignee.login)) {
        throw new PolicyError(
          `write verification failed: card ${input.repository}#${created.number} is not assigned to ${assignee.login}`,
        );
      }
      return after;
    } catch (error) {
      await this.rollbackIssueCard(target, created.contentId, itemId);
      throw error;
    }
  }

  /**
   * GitHub's built-in "item added to project" workflow can set a new item to
   * Todo asynchronously, overwriting a status set just before it fires. Read
   * back and re-apply the expected status a bounded number of times.
   */
  private async reconcileStatus(
    target: BoardTarget,
    selector: CallContext,
    ref: { repository: string; number: number },
    expected: Status,
  ): Promise<BoardItem> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const item = await this.itemFor(selector, ref);
      if (item.status === expected) return item;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        await this.gateway.updateStatus(target, item, expected);
      }
    }
    return this.itemFor(selector, ref);
  }

  /** Best-effort compensation after a failed create: no half-built card survives. */
  private async rollbackIssueCard(target: BoardTarget, contentId: string, itemId: string | undefined): Promise<void> {
    if (itemId !== undefined) {
      try {
        await this.gateway.deleteBoardItem(target, itemId);
      } catch {
        // Keep the original failure; the leftover is reported by the caller's error.
      }
    }
    try {
      await this.gateway.deleteIssue(contentId);
    } catch {
      // Keep the original failure.
    }
  }

  async createDraftCard(
    selector: CallContext,
    project: string,
    title: string,
    body: string,
    priority?: string,
    assigneeLogin?: string,
  ): Promise<BoardItem> {
    if (!project) throw new PolicyError("project is required to create a draft card — call board_projects to see the Project values");
    if (!title.trim() || !body.trim()) throw new PolicyError("draft title and body are required");
    const target = this.board(selector);
    const viewer = await this.gateway.viewer();
    const assignee = await this.resolveAssignee(selector, viewer, assigneeLogin, undefined);
    const createdStatus = this.newCardStatus(selector.role, "draft");
    // A draft is a conversation from the first line: the initial text is its
    // first message section, heading carrying the date and the author.
    const firstMessage = renderDraftMessages([
      {
        date: this.today(),
        author: viewer.login,
        body: body.trim(),
        signature: `— ${selector.role} (AI agent) · ${viewer.login}`,
      },
    ]);
    const created = await this.gateway.createDraftOnBoard(target, {
      title: title.trim(),
      body: firstMessage,
      assigneeIds: [assignee.id],
    });
    const item: BoardItem = {
      itemId: created.itemId,
      contentId: created.contentId,
      type: "DRAFT_ISSUE",
      title: title.trim(),
      body: firstMessage,
      status: createdStatus,
      project,
      assignees: [assignee.login],
      updatedAt: "",
      comments: [],
    };
    try {
      await this.gateway.setFieldValue(target, item, "Project", project);
      if (priority) await this.gateway.setFieldValue(target, item, "Priority", priority);
      await this.gateway.updateStatus(target, item, createdStatus);
      const after = await this.findDraftByTitleEventually(selector, title.trim());
      if (after.status !== createdStatus) {
        await this.gateway.updateStatus(target, after, createdStatus);
      }
      const verified = await this.findDraftByTitleEventually(selector, title.trim());
      if (verified.status !== createdStatus || verified.project !== project) {
        throw new PolicyError(
          `write verification failed: expected project ${project} at ${createdStatus}, read ${verified.project ?? "empty"} at ${verified.status ?? "empty"}`,
        );
      }
      if (!verified.assignees.includes(assignee.login)) {
        throw new PolicyError(
          `write verification failed: draft "${title.trim()}" is not assigned to ${assignee.login}`,
        );
      }
      return verified;
    } catch (error) {
      try {
        await this.gateway.deleteBoardItem(target, created.itemId);
      } catch {
        // Keep the original failure.
      }
      throw error;
    }
  }

  private async scratchpadItemByTitle(selector: CallContext, title: string): Promise<BoardItem> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const found = items.find((item) => item.title === title);
    if (!found) throw new PolicyError(`created card ${title} was not found on the board`);
    return found;
  }

  /**
   * The board listing is eventually consistent: a newly created draft can take a
   * moment to appear. Poll a bounded number of times before declaring it missing.
   */
  private async findDraftByTitleEventually(selector: CallContext, title: string): Promise<BoardItem> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const items = await this.gateway.listProjectItems(this.board(selector));
      const found = items.find((item) => item.title === title);
      if (found) return found;
      if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
    throw new PolicyError(`created card ${title} was not found on the board`);
  }

  async setCardPriority(selector: CallContext, repository: string, number: number, priority: string): Promise<BoardItem> {
    const item = await this.cardForRole(selector, repositoryRef(repository, number));
    await this.gateway.setFieldValue(this.board(selector), item, "Priority", priority);
    const after = await this.itemFor(selector, repositoryRef(repository, number));
    if (after.priority !== priority) {
      throw new PolicyError(`write verification failed: expected priority ${priority}, read ${after.priority ?? "empty"}`);
    }
    return after;
  }

  /** Today's date as the draft section heading uses it: `YYYY-MM-DD`. */
  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * Find an ordinary draft (not a devops-managed record) by exact title in the
   * selected project. The developer may only reach drafts assigned to itself.
   */
  private async ordinaryDraft(selector: CallContext, project: string, title: string): Promise<BoardItem> {
    if (!project) throw new PolicyError("project is required — call board_projects to see the Project values");
    if (isDevopsRecord(title)) {
      throw new PolicyError(
        `${title} is a managed record — use its own tools (scratchpad: devops_read_scratchpad; environment: devops_env_read; summary: devops_summary_set)`,
      );
    }
    const items = await this.gateway.listProjectItems(this.board(selector));
    const item = items.find(
      (candidate) =>
        candidate.type === "DRAFT_ISSUE" &&
        candidate.title === title &&
        candidate.project === project,
    );
    if (!item) throw new PolicyError(`draft ${title} was not found in project ${project}`);
    if (selector.role === "developer") {
      const viewer = await this.gateway.viewer();
      if (!item.assignees.includes(viewer.login)) {
        throw new PolicyError(
          `draft "${title}" is not assigned to ${viewer.login} — a developer may read or reply only to its own drafts`,
        );
      }
    }
    return item;
  }

  private draftConversation(item: BoardItem): DraftConversation {
    return {
      itemId: item.itemId,
      title: item.title,
      project: item.project ?? "-",
      status: item.status,
      assignees: item.assignees,
      messages: parseDraftMessages(item.body),
    };
  }

  /**
   * Read a draft as its dated, authored sections. Each `### <date> — <author>`
   * block is one message; a draft with no sections is returned with `messages: []`
   * if its body is empty, else as the single undated message in `body` below.
   */
  async draftRead(selector: CallContext, project: string, title: string): Promise<DraftConversation> {
    const item = await this.ordinaryDraft(selector, project, title);
    const conversation = this.draftConversation(item);
    if (conversation.messages.length === 0 && item.body.trim() !== "") {
      // Legacy draft: one undated body, attributed to the item's creator.
      conversation.messages = [
        { date: "", author: item.author ?? "unknown", body: item.body.trim() },
      ];
    }
    return conversation;
  }

  /**
   * Append a new message section to a draft. The section heading carries the
   * date and the authenticated login; the status moves to the other side's
   * turn — the developer's reply sets `Waiting` (devops's turn), devops's reply
   * sets `Requires followup` (developer's turn).
   */
  async draftReply(selector: CallContext, project: string, title: string, body: string): Promise<DraftConversation> {
    const text = body.trim();
    if (!text) throw new PolicyError("reply text is required");
    const item = await this.ordinaryDraft(selector, project, title);
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const messages = appendDraftMessage(
      item.body,
      {
        date: this.today(),
        author: viewer.login,
        body: text,
        signature: `— ${selector.role} (AI agent) · ${viewer.login}`,
      },
      item.author,
    );
    await this.gateway.updateDraftBody(item, renderDraftMessages(messages));
    let after = await this.itemForDraft(selector, item);
    if (!sameMembers(after.assignees, before)) throw new PolicyError("write verification failed: draft assignee changed");
    const nextStatus: Status = selector.role === "developer" ? "Waiting" : "Requires followup";
    if (after.status !== nextStatus) {
      await this.gateway.updateStatus(this.board(selector), after, nextStatus);
      after = await this.itemForDraft(selector, item);
      if (after.status !== nextStatus) {
        throw new PolicyError(
          `write verification failed: expected status ${nextStatus}, read ${after.status ?? "empty"}`,
        );
      }
    }
    return this.draftConversation(after);
  }

  /**
   * Replace the text of one of the caller's own draft sections — the section
   * the index points at must be authored by the authenticated login, and the
   * section's date and author are kept.
   */
  async draftEditSection(
    selector: CallContext,
    project: string,
    title: string,
    index: number,
    body: string,
  ): Promise<DraftConversation> {
    const text = body.trim();
    if (!text) throw new PolicyError("section text is required");
    const item = await this.ordinaryDraft(selector, project, title);
    const messages = parseDraftMessages(item.body);
    if (!Number.isInteger(index) || index < 0 || index >= messages.length) {
      throw new PolicyError(
        `draft "${title}" has ${messages.length} section(s); index ${index} is out of range`,
      );
    }
    const viewer = await this.gateway.viewer();
    const section = messages[index]!;
    if (section.author !== viewer.login) {
      throw new PolicyError(
        `section ${index} was written by ${section.author} — you may edit only your own section (${viewer.login})`,
      );
    }
    const before = [...item.assignees];
    await this.gateway.updateDraftBody(item, renderDraftMessages(replaceDraftMessage(messages, index, text)));
    const after = await this.itemForDraft(selector, item);
    if (!sameMembers(after.assignees, before)) throw new PolicyError("write verification failed: draft assignee changed");
    return this.draftConversation(after);
  }

  private async itemForDraft(selector: CallContext, item: BoardItem): Promise<BoardItem> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const found = items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new PolicyError("draft disappeared after writing");
    return found;
  }

  /**
   * Remove a card or draft from the board. Devops may remove any card or draft
   * in the project; the developer may remove only items assigned to itself.
   * Managed devops records (scratchpad, environment, summary) keep their own
   * tools and are refused here.
   */
  async deleteItem(
    selector: CallContext,
    input: {
      title?: string | undefined;
      repository?: string | undefined;
      number?: number | undefined;
    },
  ): Promise<{ removed: BoardItem; deletedIssue: boolean }> {
    const target = this.board(selector);
    const byRef = input.repository !== undefined && input.number !== undefined;
    if (!byRef && !input.title) {
      throw new PolicyError("pass repository and number, or the exact draft title");
    }
    const items = await this.gateway.listProjectItems(target);
    const matches = items.filter((item) => {
      if (!this.inScope(item, selector)) return false;
      if (byRef) {
        return item.type === "ISSUE" && item.repository === input.repository && item.number === input.number;
      }
      return item.type === "DRAFT_ISSUE" && item.title === input.title;
    });
    if (matches.length === 0) {
      throw new PolicyError("no item was found for the given reference in this project");
    }
    if (matches.length > 1) {
      throw new PolicyError("more than one item matches that reference; pass an issue reference instead");
    }
    const item = matches[0]!;
    const label = item.type === "ISSUE" ? `${item.repository}#${item.number}` : `draft "${item.title}"`;
    if (isDevopsRecord(item.title)) {
      throw new PolicyError(`${label} is a managed devops record — edit or remove it with its own tool`);
    }
    if (selector.role === "developer") {
      const viewer = await this.gateway.viewer();
      if (!item.assignees.includes(viewer.login)) {
        throw new PolicyError(
          `refusing to delete ${label}: a developer may remove only a card or draft assigned to itself (${viewer.login})`,
        );
      }
    }
    let deletedIssue = false;
    if (item.type === "ISSUE" && item.contentId) {
      try {
        await this.gateway.deleteIssue(item.contentId);
        deletedIssue = true;
      } catch {
        // The board link can still be removed; report the issue as not deleted.
      }
    }
    await this.gateway.deleteBoardItem(target, item.itemId).catch(() => {
      // Deleting the backing issue already removed the board item; the read-back below confirms it.
    });
    const after = await this.gateway.listProjectItems(target);
    if (after.some((candidate) => candidate.itemId === item.itemId)) {
      throw new PolicyError("write verification failed: the item is still on the board");
    }
    // The card is gone: drop its pad entry so the pad does not keep a dead card.
    if (item.type === "ISSUE" && item.project) {
      await this.removeCardFromPad(selector, item.project, item.number);
    }
    return { removed: item, deletedIssue };
  }

  /**
   * Post a signed comment on a card: nothing else changes — status, assignees
   * and the issue stay as they are. Devops may comment on any card in the
   * project; the Developer only on a card assigned to itself.
   */
  async commentCard(selector: CallContext, repository: string, number: number, body: string): Promise<BoardItem> {
    const item = await this.cardForRole(selector, repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("comments require an issue-backed card");
    const text = body.trim();
    if (!text) throw new PolicyError("comment body is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    const signed = signText(selector.role, viewer.login, text);
    await this.gateway.addComment(item, signed);
    const after = await this.itemFor(selector, repositoryRef(repository, number));
    if (!sameMembers(after.assignees, before)) throw new PolicyError("write verification failed: assignee changed");
    if (beforeState && after.state !== beforeState) throw new PolicyError("write verification failed: issue state changed");
    const last = after.comments.at(-1);
    if (!last || !last.body.includes(text)) {
      throw new PolicyError("write verification failed: expected comment was not found");
    }
    return after;
  }

  /**
   * Replace the text of one comment. Only its author may edit it; the
   * replacement is signed like any posted text, then read back. The previous
   * text is overwritten, not kept — a correction that must stay on record is
   * a new comment instead.
   */
  async editComment(
    selector: CallContext,
    repository: string,
    number: number,
    commentId: string,
    body: string,
  ): Promise<BoardItem> {
    const id = commentId.trim();
    if (!id) throw new PolicyError("comment id is required");
    const item = await this.cardForRole(selector, repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("comments require an issue-backed card");
    const comment = item.comments.find((candidate) => candidate.id === id);
    if (!comment) {
      throw new PolicyError(
        `comment ${id} was not found on ${item.repository}#${item.number} (only the card's recent comments are visible)`,
      );
    }
    const viewer = await this.gateway.viewer();
    if (comment.author !== viewer.login) {
      throw new PolicyError(
        `comment ${id} is authored by ${comment.author} — you may edit only your own comment (${viewer.login})`,
      );
    }
    const text = body.trim();
    if (!text) throw new PolicyError("comment body is required");
    const signed = signText(selector.role, viewer.login, text);
    await this.gateway.updateComment(id, signed);
    const after = await this.itemFor(selector, repositoryRef(repository, number));
    const updated = after.comments.find((candidate) => candidate.id === id);
    if (!updated || !updated.body.includes(text)) {
      throw new PolicyError("write verification failed: comment body was not stored");
    }
    return after;
  }

  /**
   * Replace the card's or draft's assignee. Devops only; a card always carries
   * exactly one assignee. Drafts are addressed by exact title, issue cards by
   * repository + number. The new login is resolved through the same rules as
   * creation (`"self"` or an assignable login), written, then read back.
   */
  async devopsReassignCard(
    selector: CallContext,
    input: {
      repository?: string | undefined;
      number?: number | undefined;
      title?: string | undefined;
      assignee: string;
    },
  ): Promise<{ item: BoardItem; previousAssignee: string | null }> {
    this.assertDevops(selector);
    const target = this.board(selector);
    const byRef = input.repository !== undefined && input.number !== undefined;
    if (!byRef && !input.title) {
      throw new PolicyError("pass repository and number, or the exact draft title");
    }
    if (!input.assignee?.trim()) {
      throw new PolicyError('assignee is required: pass "self" for your own account or the GitHub login the work belongs to');
    }
    const items = await this.gateway.listProjectItems(target);
    const matches = items.filter((item) => {
      if (!this.inScope(item, selector)) return false;
      if (byRef) {
        return item.type === "ISSUE" && item.repository === input.repository && item.number === input.number;
      }
      return item.type === "DRAFT_ISSUE" && item.title === input.title;
    });
    if (matches.length === 0) {
      throw new PolicyError("no item was found for the given reference in this project");
    }
    if (matches.length > 1) {
      throw new PolicyError("more than one item matches that reference; pass an issue reference instead");
    }
    const item = matches[0]!;
    const label = item.type === "ISSUE" ? `${item.repository}#${item.number}` : `draft "${item.title}"`;
    if (isDevopsRecord(item.title)) {
      throw new PolicyError(`${label} is a managed devops record — its assignee stays the devops account`);
    }
    const viewer = await this.gateway.viewer();
    const assignee = await this.resolveAssignee(
      selector,
      viewer,
      input.assignee,
      item.type === "ISSUE" ? item.repository : undefined,
    );
    const previousAssignee = item.assignees.length > 0 ? item.assignees.join(", ") : null;
    await this.gateway.replaceAssignees(item, [assignee.login]);
    const after =
      item.type === "ISSUE"
        ? await this.itemFor(selector, repositoryRef(item.repository ?? "", item.number ?? 0))
        : await this.itemForDraft(selector, item);
    if (!sameMembers(after.assignees, [assignee.login])) {
      throw new PolicyError(
        `write verification failed: expected assignee ${assignee.login}, read ${after.assignees.length > 0 ? after.assignees.join(", ") : "empty"}`,
      );
    }
    return { item: after, previousAssignee };
  }

  /**
   * Replace the body of a card the caller created. The creator owns the text:
   * devops may edit the body of a card it created (even if assigned to the
   * developer), the developer may edit the body of a card it created. A card
   * created by the other side is refused.
   */
  async editCardBody(
    selector: CallContext,
    repository: string,
    number: number,
    body: string,
  ): Promise<BoardItem> {
    const item = await this.cardForRole(selector, repositoryRef(repository, number));
    const viewer = await this.gateway.viewer();
    if (!item.author || item.author !== viewer.login) {
      const creator = item.author ?? "an unknown account";
      throw new PolicyError(
        `card #${item.number ?? "?"} was created by ${creator} — you may edit only a card you created (${viewer.login})`,
      );
    }
    const text = body.trim();
    if (!text) throw new PolicyError("card body is required");
    const signed = signText(selector.role, viewer.login, text);
    await this.gateway.updateIssueBody(item, signed);
    const after = await this.itemFor(selector, repositoryRef(repository, number));
    if (after.body !== signed) {
      throw new PolicyError("write verification failed: card body was not stored");
    }
    return after;
  }
}

export { DEVOPS_OWNED, DEVELOPER_STATUSES };
