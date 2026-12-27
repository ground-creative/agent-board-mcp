import type {
  BoardConfig,
  BoardGateway,
  BoardItem,
  BoardSelector,
  BoardTarget,
  CallContext,
  CardRef,
  Role,
  Status,
} from "./types.js";
import { parsePullRequestUrl, repositoryRef, sameMembers } from "./types.js";

export class PolicyError extends Error {}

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

export interface BoardService {
  config(): BoardConfig;
  whoami(ctx: CallContext): Promise<{ login: string; role: Role }>;
  triage(ctx: CallContext): Promise<{ cards: BoardItem[]; scratchpads: BoardItem[] }>;
  getCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  developerStartCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  developerAskQuestion(ctx: CallContext, repository: string, number: number, question: string): Promise<BoardItem>;
  developerHandoffCard(
    ctx: CallContext,
    repository: string,
    number: number,
    report: string,
    prUrl: string,
  ): Promise<BoardItem>;
  devopsReadScratchpad(ctx: CallContext, project: string): Promise<BoardItem | null>;
  devopsWriteScratchpad(ctx: CallContext, project: string, body: string): Promise<BoardItem>;
  devopsReviewCard(ctx: CallContext, repository: string, number: number): Promise<BoardItem>;
  devopsReturnCard(ctx: CallContext, repository: string, number: number, reason: string): Promise<BoardItem>;
  devopsCompleteCard(ctx: CallContext, repository: string, number: number, note: string): Promise<BoardItem>;
  devopsVerifyProduction(ctx: CallContext, repository: string, number: number, evidence: string): Promise<BoardItem>;
  createIssueCard(
    ctx: CallContext,
    input: {
      repository: string;
      title: string;
      body: string;
      priority?: string | undefined;
    },
  ): Promise<BoardItem>;
  createDraftCard(
    ctx: CallContext,
    project: string,
    title: string,
    body: string,
    priority?: string | undefined,
  ): Promise<BoardItem>;
  setCardPriority(ctx: CallContext, repository: string, number: number, priority: string): Promise<BoardItem>;
  devopsEditDraft(ctx: CallContext, project: string, title: string, body: string): Promise<BoardItem>;
}

export class BoardService implements BoardService {
  /** Scratchpad body last handed to this session, keyed by board + project. */
  private readonly scratchpadReads = new Map<string, string>();

  constructor(
    private readonly gateway: BoardGateway,
    private readonly cfg: BoardConfig,
  ) {}

  private readKey(selector: BoardSelector, project: string): string {
    const board = this.board(selector);
    return `${board.org}/${board.projectNumber}/${project}`;
  }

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
    if (!selector.project) throw new PolicyError('project is required: pass a Project value or "all"');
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

  /** "all" means no Project-field filter; any other value must match exactly. */
  private inScope(item: BoardItem, selector: BoardSelector): boolean {
    return selector.project === "all" || item.project === selector.project;
  }

  private async itemFor(selector: BoardSelector, ref: CardRef): Promise<BoardItem> {
    const item = await this.gateway.getItem(this.board(selector), ref);
    if (!item) throw new PolicyError(`card ${ref.repository}#${ref.number} was not found on the board`);
    if (!this.inScope(item, selector)) {
      throw new PolicyError(`card ${ref.repository}#${ref.number} is outside project ${selector.project}`);
    }
    return item;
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
    const items = await this.gateway.listProjectItems(this.board(selector));
    const scratchpads = items.filter(
      (item) =>
        item.type === "DRAFT_ISSUE" &&
        item.title.startsWith("[devops scratchpad] ") &&
        this.inScope(item, selector),
    );
    const cards = items.filter((item) => {
      if (item.type !== "ISSUE" || item.state !== "OPEN" || !this.inScope(item, selector) || item.status === null) {
        return false;
      }
      if (selector.role === "developer") {
        return item.assignees.includes(viewer.login) && DEV_TURN.has(item.status);
      }
      return item.status === "Waiting" || item.status === "In review";
    });
    return { cards, scratchpads };
  }

  async getCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    return this.itemFor(selector, repositoryRef(repository, number));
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

  private async devopsItem(selector: CallContext, repository: string, number: number, allowClosed = false): Promise<BoardItem> {
    const item = await this.itemFor(selector, repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("DevOps operations require an issue-backed card");
    if (!allowClosed && item.state !== "OPEN") throw new PolicyError("card issue is not open");
    return item;
  }

  private assertDevStatus(item: BoardItem, allowed: Set<Status>): void {
    if (item.status === null || !allowed.has(item.status)) {
      throw new PolicyError(`card is at ${item.status ?? "unset"} and cannot make this Developer transition`);
    }
  }

  async developerStartCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, new Set(["Todo", "Requires followup"]));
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
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— developer (AI agent) · ground-creative`);
    await this.gateway.updateStatus(this.board(selector), item, "Waiting");
    return this.readBack(selector, item, "Waiting", before, beforeState, text);
  }

  async developerHandoffCard(
    selector: CallContext,
    repository: string,
    number: number,
    report: string,
    prUrl: string,
  ): Promise<BoardItem> {
    this.assertDeveloper(selector);
    const item = await this.developerItem(selector, repository, number);
    this.assertDevStatus(item, new Set(["In progress"]));
    const text = report.trim();
    if (!text) throw new PolicyError("completion report is required");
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
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\nPull request: ${pr.url}\n\n— developer (AI agent) · ground-creative`);
    await this.gateway.updateStatus(this.board(selector), item, "Waiting");
    return this.readBack(selector, item, "Waiting", before, beforeState, text);
  }

  private scratchpadTitle(project: string): string {
    return `[devops scratchpad] ${project}`;
  }

  private scratchpadIn(items: BoardItem[], project: string): BoardItem | undefined {
    if (!project) throw new PolicyError("project is required to find the DevOps scratchpad");
    const title = this.scratchpadTitle(project);
    const matches = items.filter(
      (item) => item.type === "DRAFT_ISSUE" && item.title === title && item.project === project,
    );
    if (matches.length > 1) throw new PolicyError(`more than one DevOps scratchpad exists for ${project}`);
    return matches[0];
  }

  private async scratchpadItem(selector: CallContext, project: string): Promise<BoardItem | undefined> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    return this.scratchpadIn(items, project);
  }

  async devopsReadScratchpad(selector: CallContext, project: string): Promise<BoardItem | null> {
    this.assertDevops(selector);
    const scratchpad = await this.scratchpadItem(selector, project);
    if (scratchpad) this.scratchpadReads.set(this.readKey(selector, project), scratchpad.body);
    return scratchpad ?? null;
  }

  private async requireScratchpad(selector: CallContext, project: string, items?: BoardItem[]): Promise<BoardItem> {
    const list = items ?? (await this.gateway.listProjectItems(this.board(selector)));
    const scratchpad = this.scratchpadIn(list, project);
    if (!scratchpad) {
      throw new PolicyError(
        `no scratchpad ${this.scratchpadTitle(project)} on this board — create it (devops-rules references/scratchpad.md)`,
      );
    }
    const login = (await this.gateway.viewer()).login;
    if (!scratchpad.assignees.includes(login)) {
      throw new PolicyError(`scratchpad ${this.scratchpadTitle(project)} is not assigned to ${login}`);
    }
    return scratchpad;
  }

  /** Card numbers written as `### Card #<n>` subsections inside `## Checklist`. */
  private checklistCards(body: string): Set<number> {
    const numbers = new Set<number>();
    const lines = body.split(/\r?\n/);
    let inChecklist = false;
    let sawChecklist = false;
    for (const line of lines) {
      if (/^##\s+/.test(line)) {
        inChecklist = /^##\s+checklist\s*$/i.test(line);
        if (inChecklist) sawChecklist = true;
        continue;
      }
      if (!inChecklist) continue;
      const match = /^###\s+Card\s+#(\d+)\b/i.exec(line);
      if (match) numbers.add(Number(match[1]));
    }
    if (!sawChecklist) {
      throw new PolicyError(
        "scratchpad body has no `## Checklist` section — shape: devops-rules references/scratchpad.md",
      );
    }
    return numbers;
  }

  private assertChecklistMatchesBoard(
    scratchpad: BoardItem,
    project: string,
    items: BoardItem[],
    actingCard?: number,
  ): void {
    const listed = this.checklistCards(scratchpad.body);
    const open = items
      .filter((item) => item.type === "ISSUE" && item.state === "OPEN" && item.project === project && item.number !== undefined)
      .map((item) => item.number as number);
    const missing = open.filter((number) => !listed.has(number));
    // The card being moved may still be listed after it closed by this role's own completion.
    const stale = [...listed].filter((number) => !open.includes(number) && number !== actingCard);
    if (missing.length === 0 && stale.length === 0) return;
    const parts: string[] = [];
    if (missing.length) parts.push(`not listed: card ${missing.join(", ")}`);
    if (stale.length) parts.push(`listed but not open in ${project}: card ${stale.join(", ")}`);
    throw new PolicyError(
      `scratchpad checklist is out of date for ${project}: ${parts.join("; ")} — rebuild it from the board with devops_write_scratchpad (devops-rules references/scratchpad.md)`,
    );
  }

  private assertScratchpadWasRead(selector: BoardSelector, project: string, scratchpad: BoardItem): void {
    const read = this.scratchpadReads.get(this.readKey(selector, project));
    if (read === undefined) {
      throw new PolicyError(
        `read the scratchpad for ${project} with devops_read_scratchpad before changing a card`,
      );
    }
    if (read !== scratchpad.body) {
      throw new PolicyError(
        `scratchpad for ${project} changed since it was last read — call devops_read_scratchpad again`,
      );
    }
  }

  async devopsWriteScratchpad(selector: CallContext, project: string, body: string): Promise<BoardItem> {
    this.assertDevops(selector);
    const scratchpad = await this.requireScratchpad(selector, project);
    const text = body.trim();
    if (!text) throw new PolicyError("scratchpad body is required");
    const before = [...scratchpad.assignees];
    await this.gateway.updateDraftBody(scratchpad, text);
    const after = await this.requireScratchpad(selector, project);
    if (!sameMembers(after.assignees, before)) {
      throw new PolicyError("write verification failed: scratchpad assignee changed");
    }
    if (after.body !== text) {
      throw new PolicyError("write verification failed: scratchpad body was not stored");
    }
    this.scratchpadReads.set(this.readKey(selector, project), after.body);
    return after;
  }

  private async devopsTransitionItem(selector: CallContext, repository: string, number: number, allowClosed = false): Promise<BoardItem> {
    this.assertDevops(selector);
    const item = await this.devopsItem(selector, repository, number, allowClosed);
    if (!allowClosed && item.state !== "OPEN") throw new PolicyError("card issue is not open");
    if (item.status === null) throw new PolicyError("card status is empty");
    if (!item.project) throw new PolicyError("card has no Project value");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const scratchpad = await this.requireScratchpad(selector, item.project, items);
    this.assertScratchpadWasRead(selector, item.project, scratchpad);
    this.assertChecklistMatchesBoard(scratchpad, item.project, items, number);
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

  async devopsReviewCard(selector: CallContext, repository: string, number: number): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    if (item.status !== "Waiting") {
      throw new PolicyError(`card must be Waiting before DevOps review, got ${item.status}`);
    }
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(this.board(selector), item, "In review");
    return this.readBack(selector, item, "In review", before, beforeState);
  }

  async devopsReturnCard(selector: CallContext, repository: string, number: number, reason: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    if (item.status !== "In review") {
      throw new PolicyError(`card must be In review before returning it, got ${item.status}`);
    }
    const text = reason.trim();
    if (!text) throw new PolicyError("return reason is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    await this.gateway.updateStatus(this.board(selector), item, "Requires followup");
    return this.readBack(selector, item, "Requires followup", before, beforeState, text);
  }

  async devopsCompleteCard(selector: CallContext, repository: string, number: number, note: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number);
    if (item.status !== "In review") {
      throw new PolicyError(`card must be In review before completion, got ${item.status}`);
    }
    const text = note.trim();
    if (!text) throw new PolicyError("completion note is required");
    const viewer = await this.gateway.viewer();
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    return this.completeCard(selector, item, "Done");
  }

  async devopsVerifyProduction(selector: CallContext, repository: string, number: number, evidence: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.devopsTransitionItem(selector, ref.repository, ref.number, true);
    if (item.status !== "Done") {
      throw new PolicyError(`card must be Done before production verification, got ${item.status}`);
    }
    const text = evidence.trim();
    if (!text) throw new PolicyError("production evidence is required");
    const viewer = await this.gateway.viewer();
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    return this.completeCard(selector, item, "Production");
  }

  /** New work is handed to the other side, so a new card is always Waiting, never a work-in-progress status. */
  private assertNewCardStatus(status: string | undefined): void {
    if (status !== undefined && status !== "Waiting") {
      throw new PolicyError(`new cards are created at Waiting, got ${status}`);
    }
  }

  async createIssueCard(
    selector: CallContext,
    input: { repository: string; title: string; body: string; priority?: string | undefined },
  ): Promise<BoardItem> {
    if (!input.title.trim()) throw new PolicyError("card title is required");
    if (!input.body.trim()) throw new PolicyError("card body is required");
    this.assertNewCardStatus(undefined);
    const target = this.board(selector);
    const viewer = await this.gateway.viewer();
    const created = await this.gateway.createIssue({
      repository: input.repository,
      title: input.title.trim(),
      body: input.body.trim(),
    });
    const itemId = await this.gateway.addIssueToBoard(target, created.contentId);
    await this.gateway.assignIssue(created.contentId, [viewer.login]);
    const item: BoardItem = {
      itemId,
      contentId: created.contentId,
      type: "ISSUE",
      repository: input.repository,
      number: created.number,
      title: input.title.trim(),
      body: input.body.trim(),
      url: created.url,
      state: "OPEN",
      status: "Waiting",
      project: null,
      assignees: [viewer.login],
      updatedAt: "",
      comments: [],
    };
    await this.gateway.setFieldValue(target, item, "Project", selector.project);
    if (input.priority) await this.gateway.setFieldValue(target, item, "Priority", input.priority);
    await this.gateway.updateStatus(target, item, "Waiting");
    return this.itemFor(selector, { repository: input.repository, number: created.number });
  }

  async createDraftCard(
    selector: CallContext,
    project: string,
    title: string,
    body: string,
    priority?: string,
  ): Promise<BoardItem> {
    this.assertNewCardStatus(undefined);
    if (!project || project === "all") throw new PolicyError("project is required to create a draft card");
    if (!title.trim() || !body.trim()) throw new PolicyError("draft title and body are required");
    const target = this.board(selector);
    const viewer = await this.gateway.viewer();
    const created = await this.gateway.createDraftOnBoard(target, { title: title.trim(), body: body.trim() });
    const item: BoardItem = {
      itemId: created.itemId,
      contentId: created.contentId,
      type: "DRAFT_ISSUE",
      title: title.trim(),
      body: body.trim(),
      status: "Waiting",
      project,
      assignees: [viewer.login],
      updatedAt: "",
      comments: [],
    };
    await this.gateway.setFieldValue(target, item, "Project", project);
    if (priority) await this.gateway.setFieldValue(target, item, "Priority", priority);
    await this.gateway.updateStatus(target, item, "Waiting");
    await this.gateway.updateDraftAssignees(item, [viewer.login]);
    return this.scratchpadItemByTitle(selector, title.trim());
  }

  private async scratchpadItemByTitle(selector: CallContext, title: string): Promise<BoardItem> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const found = items.find((item) => item.title === title);
    if (!found) throw new PolicyError(`created card ${title} was not found on the board`);
    return found;
  }

  async setCardPriority(selector: CallContext, repository: string, number: number, priority: string): Promise<BoardItem> {
    const item = await this.itemFor(selector, repositoryRef(repository, number));
    await this.gateway.setFieldValue(this.board(selector), item, "Priority", priority);
    return this.itemFor(selector, repositoryRef(repository, number));
  }

  async devopsEditDraft(selector: CallContext, project: string, title: string, body: string): Promise<BoardItem> {
    this.assertDevops(selector);
    if (!project || project === "all") throw new PolicyError("project is required to edit a draft");
    const items = await this.gateway.listProjectItems(this.board(selector));
    const item = items.find(
      (candidate) =>
        candidate.type === "DRAFT_ISSUE" &&
        candidate.title === title &&
        this.inScope(candidate, { ...selector, project }),
    );
    if (!item) throw new PolicyError(`draft ${title} was not found in project ${project}`);
    const before = [...item.assignees];
    await this.gateway.updateDraftBody(item, body.trim());
    const after = await this.itemForDraft(selector, item);
    if (!sameMembers(after.assignees, before)) throw new PolicyError("write verification failed: draft assignee changed");
    return after;
  }

  private async itemForDraft(selector: CallContext, item: BoardItem): Promise<BoardItem> {
    const items = await this.gateway.listProjectItems(this.board(selector));
    const found = items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new PolicyError("draft disappeared after writing");
    return found;
  }
}

export { DEVOPS_OWNED, DEVELOPER_STATUSES };
