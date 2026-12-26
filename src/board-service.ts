import { readFocusMarker, withFocusMarker } from "./focus.js";
import type {
  BoardConfig,
  BoardGateway,
  BoardItem,
  CardRef,
  FocusMarker,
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
  whoami(): Promise<{ login: string; role: Role }>;
  triage(): Promise<{ cards: BoardItem[]; scratchpad?: BoardItem }>;
  getCard(repository: string, number: number): Promise<BoardItem>;
  developerStartCard(repository: string, number: number): Promise<BoardItem>;
  developerAskQuestion(repository: string, number: number, question: string): Promise<BoardItem>;
  developerHandoffCard(
    repository: string,
    number: number,
    report: string,
    prUrl: string,
  ): Promise<BoardItem>;
  devopsReadScratchpad(): Promise<BoardItem | null>;
  devopsWriteScratchpad(entry: string, focus?: { repository: string; number: number }): Promise<BoardItem>;
  devopsReviewCard(repository: string, number: number): Promise<BoardItem>;
  devopsReturnCard(repository: string, number: number, reason: string): Promise<BoardItem>;
  devopsCompleteCard(repository: string, number: number, note: string): Promise<BoardItem>;
  devopsVerifyProduction(repository: string, number: number, evidence: string): Promise<BoardItem>;
}

export class BoardService implements BoardService {
  constructor(
    private readonly gateway: BoardGateway,
    private readonly cfg: BoardConfig,
  ) {}

  config(): BoardConfig {
    return this.cfg;
  }

  private role(): Role {
    return this.cfg.role;
  }

  private assertDeveloper(): void {
    if (this.role() !== "developer") throw new PolicyError("this tool is available only to the Developer role");
  }

  private assertDevops(): void {
    if (this.role() !== "devops") throw new PolicyError("this tool is available only to the DevOps role");
  }

  private async itemFor(ref: CardRef): Promise<BoardItem> {
    const item = await this.gateway.getItem(ref);
    if (!item) throw new PolicyError(`card ${ref.repository}#${ref.number} is not on project ${this.cfg.projectName}`);
    if (item.project !== this.cfg.projectName) {
      throw new PolicyError(`card ${ref.repository}#${ref.number} is outside project ${this.cfg.projectName}`);
    }
    return item;
  }

  private async readBack(
    item: BoardItem,
    expectedStatus: Status,
    beforeAssignees: string[],
    beforeState: "OPEN" | "CLOSED" | undefined,
    expectedComment?: string,
  ): Promise<BoardItem> {
    const ref = repositoryRef(item.repository ?? "", item.number ?? 0);
    const after = await this.itemFor(ref);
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

  async whoami(): Promise<{ login: string; role: Role }> {
    const viewer = await this.gateway.viewer();
    return { login: viewer.login, role: this.role() };
  }

  async triage(): Promise<{ cards: BoardItem[]; scratchpad?: BoardItem }> {
    const viewer = await this.gateway.viewer();
    const items = await this.gateway.listProjectItems();
    if (this.role() === "developer") {
      const cards = items.filter(
        (item) =>
          item.type === "ISSUE" &&
          item.state === "OPEN" &&
          item.project === this.cfg.projectName &&
          item.assignees.includes(viewer.login) &&
          item.status !== null &&
          DEV_TURN.has(item.status),
      );
      return { cards };
    }
    const scratchpad = await this.scratchpadItem();
    const cards = items.filter(
      (item) =>
        item.type === "ISSUE" &&
        item.state === "OPEN" &&
        item.project === this.cfg.projectName &&
        item.status !== null &&
        (item.status === "Waiting" || item.status === "In review"),
    );
    return { cards, ...(scratchpad ? { scratchpad } : {}) };
  }

  async getCard(repository: string, number: number): Promise<BoardItem> {
    return this.itemFor(repositoryRef(repository, number));
  }

  private async developerItem(repository: string, number: number): Promise<BoardItem> {
    const item = await this.itemFor(repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("Developer operations require an issue-backed card");
    if (item.state !== "OPEN") throw new PolicyError("card issue is not open");
    const viewer = await this.gateway.viewer();
    if (!item.assignees.includes(viewer.login)) {
      throw new PolicyError(`card ${item.repository}#${item.number} must be assigned to ${viewer.login}`);
    }
    return item;
  }

  private async devopsItem(repository: string, number: number): Promise<BoardItem> {
    const item = await this.itemFor(repositoryRef(repository, number));
    if (item.type !== "ISSUE") throw new PolicyError("DevOps operations require an issue-backed card");
    if (item.state !== "OPEN") throw new PolicyError("card issue is not open");
    return item;
  }

  private assertDevStatus(item: BoardItem, allowed: Set<Status>): void {
    if (item.status === null || !allowed.has(item.status)) {
      throw new PolicyError(`card is at ${item.status ?? "unset"} and cannot make this Developer transition`);
    }
  }

  async developerStartCard(repository: string, number: number): Promise<BoardItem> {
    this.assertDeveloper();
    const item = await this.developerItem(repository, number);
    this.assertDevStatus(item, new Set(["Todo", "Requires followup"]));
    const viewer = await this.gateway.viewer();
    const active = (await this.gateway.listProjectItems()).find(
      (candidate) =>
        candidate.type === "ISSUE" &&
        candidate.state === "OPEN" &&
        candidate.project === this.cfg.projectName &&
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
    await this.gateway.updateStatus(item, "In progress");
    return this.readBack(item, "In progress", before, beforeState);
  }

  async developerAskQuestion(repository: string, number: number, question: string): Promise<BoardItem> {
    this.assertDeveloper();
    const item = await this.developerItem(repository, number);
    this.assertDevStatus(item, new Set(["In progress", "Requires followup", "Todo"]));
    const text = question.trim();
    if (!text) throw new PolicyError("question is required");
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— developer (AI agent) · ground-creative`);
    await this.gateway.updateStatus(item, "Waiting");
    return this.readBack(item, "Waiting", before, beforeState, text);
  }

  async developerHandoffCard(
    repository: string,
    number: number,
    report: string,
    prUrl: string,
  ): Promise<BoardItem> {
    this.assertDeveloper();
    const item = await this.developerItem(repository, number);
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
    await this.gateway.updateStatus(item, "Waiting");
    return this.readBack(item, "Waiting", before, beforeState, text);
  }

  private async scratchpadItem(): Promise<BoardItem | undefined> {
    const items = await this.gateway.listProjectItems();
    const matches = items.filter(
      (item) =>
        item.type === "DRAFT_ISSUE" &&
        item.project === this.cfg.projectName &&
        item.title === `[devops scratchpad] ${this.cfg.projectName}`,
    );
    if (matches.length > 1) throw new PolicyError("more than one DevOps scratchpad exists on this project");
    return matches[0];
  }

  async devopsReadScratchpad(): Promise<BoardItem | null> {
    this.assertDevops();
    return (await this.scratchpadItem()) ?? null;
  }

  private async requireScratchpad(): Promise<BoardItem> {
    const scratchpad = await this.scratchpadItem();
    if (!scratchpad) {
      throw new PolicyError(`DevOps scratchpad [devops scratchpad] ${this.cfg.projectName} is required`);
    }
    if (!scratchpad.assignees.includes((await this.gateway.viewer()).login)) {
      throw new PolicyError("DevOps scratchpad is not assigned to the authenticated DevOps account");
    }
    return scratchpad;
  }

  async devopsWriteScratchpad(
    entry: string,
    focus?: { repository: string; number: number },
  ): Promise<BoardItem> {
    this.assertDevops();
    const scratchpad = await this.requireScratchpad();
    const text = entry.trim();
    if (!text) throw new PolicyError("scratchpad entry is required");
    const validatedFocus = focus ? repositoryRef(focus.repository, focus.number) : undefined;
    if (validatedFocus) await this.itemFor(validatedFocus);
    const existing = readFocusMarker(scratchpad.body);
    const before = [...scratchpad.assignees];
    const viewer = await this.gateway.viewer();
    const date = new Date().toISOString().slice(0, 10);
    const datedEntry = `**${date}** — ${text}`;
    const marker: FocusMarker = {
      repository: validatedFocus?.repository ?? existing?.repository ?? "",
      number: validatedFocus?.number ?? existing?.number ?? 0,
      note: text,
      at: new Date().toISOString(),
    };
    const body = `${datedEntry}\n\n${withFocusMarker(scratchpad.body, marker)}\n\n— devops (AI agent) · ${viewer.login}`;
    await this.gateway.updateDraftBody(scratchpad, body);
    const after = await this.requireScratchpad();
    if (!sameMembers(after.assignees, before)) {
      throw new PolicyError("write verification failed: scratchpad assignee changed");
    }
    if (!after.body.includes(datedEntry)) {
      throw new PolicyError("write verification failed: scratchpad entry was not stored");
    }
    if (validatedFocus) {
      const afterFocus = readFocusMarker(after.body);
      if (!afterFocus || afterFocus.repository !== validatedFocus.repository || afterFocus.number !== validatedFocus.number) {
        throw new PolicyError("write verification failed: scratchpad focus was not stored");
      }
    }
    return after;
  }

  private async requireDevopsFocus(ref: CardRef): Promise<BoardItem> {
    this.assertDevops();
    const item = await this.devopsItem(ref.repository, ref.number);
    if (item.status === null) throw new PolicyError("card status is empty");
    const scratchpad = await this.requireScratchpad();
    const focus = readFocusMarker(scratchpad.body);
    if (!focus || focus.repository !== ref.repository || focus.number !== ref.number) {
      throw new PolicyError(
        `scratchpad must focus on ${ref.repository}#${ref.number} before this operations; current focus is ${focus ? `${focus.repository}#${focus.number}` : "none"}`,
      );
    }
    return item;
  }

  async devopsReviewCard(repository: string, number: number): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.requireDevopsFocus(ref);
    if (item.status !== "Waiting") {
      throw new PolicyError(`card must be Waiting before DevOps review, got ${item.status}`);
    }
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.updateStatus(item, "In review");
    return this.readBack(item, "In review", before, beforeState);
  }

  async devopsReturnCard(repository: string, number: number, reason: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.requireDevopsFocus(ref);
    if (item.status !== "In review") {
      throw new PolicyError(`card must be In review before returning it, got ${item.status}`);
    }
    const text = reason.trim();
    if (!text) throw new PolicyError("return reason is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    await this.gateway.updateStatus(item, "Requires followup");
    return this.readBack(item, "Requires followup", before, beforeState, text);
  }

  async devopsCompleteCard(repository: string, number: number, note: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.requireDevopsFocus(ref);
    if (item.status !== "In review") {
      throw new PolicyError(`card must be In review before completion, got ${item.status}`);
    }
    const text = note.trim();
    if (!text) throw new PolicyError("completion note is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    await this.gateway.updateStatus(item, "Done");
    return this.readBack(item, "Done", before, beforeState, text);
  }

  async devopsVerifyProduction(repository: string, number: number, evidence: string): Promise<BoardItem> {
    const ref = repositoryRef(repository, number);
    const item = await this.requireDevopsFocus(ref);
    if (item.status !== "Done") {
      throw new PolicyError(`card must be Done before production verification, got ${item.status}`);
    }
    const text = evidence.trim();
    if (!text) throw new PolicyError("production evidence is required");
    const viewer = await this.gateway.viewer();
    const before = [...item.assignees];
    const beforeState = item.state;
    await this.gateway.addComment(item, `${text}\n\n— devops (AI agent) · ${viewer.login}`);
    await this.gateway.updateStatus(item, "Production");
    return this.readBack(item, "Production", before, beforeState, text);
  }
}

export { DEVOPS_OWNED, DEVELOPER_STATUSES };
