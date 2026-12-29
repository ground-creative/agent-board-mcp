import { describe, expect, it } from "vitest";
import { BoardService } from "./board-service.js";
import type {
  BoardConfig,
  BoardGateway,
  BoardItem,
  BoardSelector,
  BoardTarget,
  CallContext,
  CardRef,
  CreatedCard,
  IssueSummary,
  NewDraftCard,
  NewIssueCard,
  PullRequest,
  Status,
  Viewer,
} from "./types.js";

class FakeGateway implements BoardGateway {
  items: BoardItem[];
  prs: Record<string, PullRequest> = {};
  statusWrites: Array<{ itemId: string; status: Status }> = [];
  comments: Array<{ itemId: string; body: string }> = [];
  draftBodies: Array<{ itemId: string; body: string }> = [];
  boards: BoardTarget[] = [];
  closedIssues: Array<{ itemId: string; reason: "completed" | "not planned" }> = [];
  nextNumber = 100;
  createdIssues: NewIssueCard[] = [];
  createdDrafts: NewDraftCard[] = [];
  fieldWrites: Array<{ itemId: string; field: string; value: string }> = [];
  priorities: Array<{ itemId: string; priority: string }> = [];
  assigned: Array<{ contentId: string; userLogins: string[] }> = [];
  deletedBoardItems: string[] = [];
  deletedIssues: string[] = [];
  editedComments: Array<{ commentId: string; body: string }> = [];
  reassigned: Array<{ itemId: string; userLogins: string[] }> = [];

  constructor(
    private readonly current: Viewer,
    items: BoardItem[],
  ) {
    this.items = items.map((item) => ({ ...item, assignees: [...item.assignees] }));
  }

  async viewer(): Promise<Viewer> {
    return this.current;
  }

  assignable: string[] = [developer.login, devops.login];

  projects: string[] = [project];

  async projectOptions(): Promise<string[]> {
    return [...this.projects];
  }

  async assignableUsers(_repository: string): Promise<string[]> {
    return [...this.assignable];
  }

  async resolveUser(login: string): Promise<Viewer | undefined> {
    const known: Record<string, Viewer> = {
      [developer.login]: developer,
      [devops.login]: devops,
      [this.current.login]: this.current,
    };
    return known[login];
  }

  async listProjectItems(board: BoardTarget): Promise<BoardItem[]> {
    this.boards.push(board);
    return this.items.map((item) => ({ ...item, assignees: [...item.assignees] }));
  }

  async getItem(board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined> {
    this.boards.push(board);
    return this.items.find(
      (item) => item.type === "ISSUE" && item.repository === ref.repository && item.number === ref.number,
    );
  }

  /** Issues that exist in a repository but sit on no board, keyed "owner/repo#N". */
  offBoardIssues: Record<string, IssueSummary> = {};

  async getIssue(repository: string, number: number): Promise<IssueSummary | undefined> {
    return this.offBoardIssues[`${repository}#${number}`];
  }

  async updateStatus(_board: BoardTarget, item: BoardItem, status: Status): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.status = status;
    this.statusWrites.push({ itemId: found.itemId, status });
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.comments.push({ id: `comment-${found.comments.length + 1}`, author: this.current.login, body, createdAt: "2026-12-26T12:00:00Z" });
    this.comments.push({ itemId: found.itemId, body });
  }

  async updateComment(commentId: string, body: string): Promise<void> {
    for (const item of this.items) {
      const comment = item.comments.find((candidate) => candidate.id === commentId);
      if (comment) {
        comment.body = body;
        this.editedComments.push({ commentId, body });
        return;
      }
    }
    throw new Error(`fake comment ${commentId} missing`);
  }

  async closeIssue(item: BoardItem, reason: "completed" | "not planned"): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.state = "CLOSED";
    this.closedIssues.push({ itemId: found.itemId, reason });
  }

  async updateDraftBody(item: BoardItem, body: string): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.body = body;
    this.draftBodies.push({ itemId: found.itemId, body });
  }

  issueBodies: Array<{ itemId: string; body: string }> = [];

  async updateIssueBody(item: BoardItem, body: string): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.body = body;
    this.issueBodies.push({ itemId: found.itemId, body });
  }

  async listNotifications(repository: string): Promise<import("./types.js").BoardNotification[]> {
    return this.notifications.filter((item) => item.repository === repository);
  }

  notifications: import("./types.js").BoardNotification[] = [];
  readNotifications: Array<{ repository: string; threadId: string }> = [];
  watched: string[] = [];

  async markNotificationRead(repository: string, threadId: string): Promise<void> {
    this.readNotifications.push({ repository, threadId });
  }

  async watchRepository(repository: string): Promise<{ repository: string; subscribed: true }> {
    this.watched.push(repository);
    return { repository, subscribed: true };
  }

  async getPullRequest(url: string): Promise<PullRequest> {
    const pr = this.prs[url];
    if (!pr) throw new Error("fake PR missing");
    return pr;
  }

  createdPrs: Array<{ repository: string; head: string; base: string; title: string; body: string }> = [];
  mergedPrs: Array<{ url: string; method: string }> = [];

  async createPullRequest(input: {
    repository: string;
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<string> {
    this.createdPrs.push(input);
    this.nextNumber += 1;
    const url = `https://github.com/${input.repository}/pull/${this.nextNumber}`;
    this.prs[url] = {
      url,
      repository: input.repository,
      number: this.nextNumber,
      state: "OPEN",
      merged: false,
      baseRefName: input.base,
      headRefName: input.head,
    };
    return url;
  }

  async mergePullRequest(url: string, method: "merge" | "squash" | "rebase"): Promise<PullRequest> {
    const pr = this.prs[url];
    if (!pr) throw new Error("fake PR missing");
    pr.merged = true;
    pr.state = "CLOSED";
    this.mergedPrs.push({ url, method });
    return pr;
  }

  async createIssue(input: NewIssueCard): Promise<{ contentId: string; number: number; url: string }> {
    this.createdIssues.push(input);
    this.nextNumber += 1;
    const number = this.nextNumber;
    const contentId = `content-${number}`;
    const url = `https://github.com/${input.repository}/issues/${number}`;
    const item: BoardItem = {
      itemId: `item-${number}`, contentId, type: "ISSUE", repository: input.repository, number,
      title: input.title, body: input.body, url, state: "OPEN", status: "Waiting", project: null,
      assignees: [], updatedAt: "", comments: [],
    };
    this.items.push(item);
    return { contentId, number, url };
  }

  async addIssueToBoard(_board: BoardTarget, contentId: string): Promise<string> {
    return this.items.find((item) => item.contentId === contentId)?.itemId ?? "missing";
  }

  async createDraftOnBoard(_board: BoardTarget, input: NewDraftCard): Promise<CreatedCard> {
    this.nextNumber += 1;
    const itemId = `draft-${this.nextNumber}`;
    const contentId = `DI_content-${this.nextNumber}`;
    const byId: Record<string, string> = {
      [this.current.id]: this.current.login,
      [developer.id]: developer.login,
      [devops.id]: devops.login,
    };
    const logins = (input.assigneeIds ?? [])
      .map((id) => byId[id] ?? id)
      .filter((login) => login === this.current.login || login === developer.login || login === devops.login);
    const item: BoardItem = {
      itemId, contentId, type: "DRAFT_ISSUE", title: input.title, body: input.body,
      status: "Waiting", project: null, assignees: logins, updatedAt: "", comments: [],
    };
    this.items.push(item);
    this.createdDrafts.push(input);
    return { itemId, contentId };
  }

  async deleteBoardItem(_board: BoardTarget, itemId: string): Promise<void> {
    this.items = this.items.filter((item) => item.itemId !== itemId);
    this.deletedBoardItems.push(itemId);
  }

  async deleteIssue(contentId: string): Promise<void> {
    this.items = this.items.filter((item) => item.contentId !== contentId);
    this.deletedIssues.push(contentId);
  }

  async setFieldValue(board: BoardTarget, item: BoardItem, field: "Project" | "Priority" | "Status", value: string): Promise<void> {
    if (field === "Status") { await this.updateStatus(board, item, value as Status); return; }
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    if (field === "Project") found.project = value;
    if (field === "Priority") {
      found.priority = value;
      this.priorities.push({ itemId: item.itemId, priority: value });
    }
    this.fieldWrites.push({ itemId: item.itemId, field, value });
  }

  async assignIssue(contentId: string, userLogins: string[]): Promise<void> {
    const found = this.items.find((candidate) => candidate.contentId === contentId);
    if (!found) throw new Error("fake item missing");
    found.assignees = [...new Set([...found.assignees, ...userLogins])];
    this.assigned.push({ contentId, userLogins });
  }

  async updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    const found = this.items.find((candidate) => candidate.contentId === item.contentId);
    if (!found) throw new Error("fake item missing");
    found.assignees = [...userLogins];
  }

  async replaceAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.assignees = [...userLogins];
    this.reassigned.push({ itemId: found.itemId, userLogins: [...userLogins] });
  }
}

const developer: Viewer = { login: "dev-account", id: "dev-id" };
const devops: Viewer = { login: "devops-account", id: "ops-id" };
const repo = "Jinda-Outsourcing-Co-Ltd/JINDA_Website";
const project = "Jinda Website";
const board: BoardSelector = { org: "Jinda-Outsourcing-Co-Ltd", projectNumber: 1, project };
const jinda: BoardSelector = { ...board, project };
const devCtx: CallContext = { ...jinda, role: "developer" };
const opsCtx: CallContext = { ...jinda, role: "devops" };
const devAll: CallContext = { ...board, role: "developer" };
const opsAll: CallContext = { ...board, role: "devops" };

function config(): BoardConfig {
  return {};
}

function card(overrides: Partial<BoardItem> = {}): BoardItem {
  return {
    itemId: "item-4",
    contentId: "content-4",
    type: "ISSUE",
    repository: repo,
    number: 4,
    title: "Fix: sample card",
    body: "## The task\n\nA card.",
    url: "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/issues/4",
    state: "OPEN",
    status: "Todo",
    project,
    assignees: [developer.login],
    updatedAt: "2026-12-26T12:00:00Z",
    comments: [],
    ...overrides,
  };
}

function scratchpad(overrides: Partial<BoardItem> = {}): BoardItem {
  return {
    itemId: "draft-scratchpad",
    contentId: "draft-content",
    type: "DRAFT_ISSUE",
    title: `[devops scratchpad] ${project}`,
    body: "## Checklist\n\n### Card #4\n\n- [x] what is still owed",
    status: "In progress",
    project,
    assignees: [devops.login],
    updatedAt: "2026-12-26T12:00:00Z",
    comments: [],
    ...overrides,
  };
}

async function readPad(svc: BoardService): Promise<void> {
  await svc.devopsReadScratchpad(opsAll, project);
}

function service(role: "developer" | "devops", items: BoardItem[], viewer = role === "developer" ? developer : devops) {
  const gateway = new FakeGateway(viewer, items);
  return { gateway, board: new BoardService(gateway, config()) };
}

describe("Board selection", () => {
  it("uses the per-call board from the tool arguments", async () => {
    const { gateway, board: svc } = service("developer", [card()]);

    await svc.developerStartCard({ role: "developer", org: "Other-Org", projectNumber: 9, project }, repo, 4);

    expect(gateway.boards).toContainEqual({ org: "Other-Org", projectNumber: 9 });
  });

  it("falls back to AGENT_BOARD_ORG / AGENT_BOARD_PROJECT_NUMBER when the call omits them", async () => {
    const gateway = new FakeGateway(developer, [card()]);
    const svc = new BoardService(gateway, {
      org: "Jinda-Outsourcing-Co-Ltd",
      projectNumber: 1,
    });

    await svc.developerStartCard({ role: "developer", project }, repo, 4);

    expect(gateway.boards).toContainEqual({ org: "Jinda-Outsourcing-Co-Ltd", projectNumber: 1 });
  });

  it("requires a board when neither the call nor the env supplies one", async () => {
    const { board: svc } = service("developer", [card()]);

    await expect(svc.developerStartCard({ role: "developer", project: "all" }, repo, 4)).rejects.toThrow(/org is required/);
  });

  it("requires project — there is no \"all\" project value", async () => {
    const { board: svc } = service("developer", [card()]);

    await expect(svc.developerStartCard({ ...devCtx, project: "" }, repo, 4)).rejects.toThrow(
      /project is required/,
    );
    await expect(svc.developerStartCard({ ...devCtx, project: "all" }, repo, 4)).rejects.toThrow(
      /outside project all/,
    );
  });

  it("returns only the items of the selected Project value", async () => {
    const { gateway, board: svc } = service("developer", [
      card({ itemId: "item-4", number: 4, project: "Jinda Website" }),
      card({ itemId: "item-5", number: 5, project: "Other Project", assignees: [developer.login] }),
    ]);
    gateway.projects = ["Jinda Website", "Other Project"];

    const result = await svc.triage(devCtx);
    expect(result.cards.map((c) => c.number)).toEqual([4]);

    const other = await svc.triage({ ...devCtx, project: "Other Project" });
    expect(other.cards.map((c) => c.number)).toEqual([5]);
  });

  it("refuses a Project value that is not on the board and names the valid ones", async () => {
    const { board: svc } = service("developer", [card()]);

    await expect(svc.triage({ ...devCtx, project: "all" })).rejects.toThrow(
      /project "all" is not a Project value on this board — valid values: Jinda Website/,
    );
    await expect(svc.listItems({ ...devCtx, project: "Nope" })).rejects.toThrow(
      /project "Nope" is not a Project value on this board/,
    );
  });
});

describe("Developer policy", () => {
  it("starts a Todo card and reads back In progress with assignee and issue state unchanged", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "Todo" })]);

    const result = await svc.developerStartCard(devCtx, repo, 4);

    expect(result.status).toBe("In progress");
    expect(result.assignees).toEqual([developer.login]);
    expect(result.state).toBe("OPEN");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "In progress" }]);
  });

  it("rejects a card assigned to someone else before any mutation", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "Todo", assignees: ["Dangerson77"] })]);

    await expect(svc.developerStartCard(devCtx, repo, 4)).rejects.toThrow(/assigned to dev-account/);
    expect(gateway.statusWrites).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });

  it("moves a card back to Todo and to Waiting with developer_set_status, no comment", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);

    const backToTodo = await svc.developerSetStatus(devCtx, repo, 4, "Todo");
    expect(backToTodo.status).toBe("Todo");
    expect(gateway.comments).toEqual([]);

    const toWaiting = await svc.developerSetStatus(devCtx, repo, 4, "Waiting");
    expect(toWaiting.status).toBe("Waiting");
    expect(gateway.comments).toEqual([]);
  });

  it("refuses a status the developer may not set, and a card at DevOps's turn", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "Todo" })]);

    await expect(svc.developerSetStatus(devCtx, repo, 4, "In review")).rejects.toThrow(
      /not a Developer status — allowed: Todo, In progress, Waiting/,
    );
    await expect(svc.developerSetStatus(devCtx, repo, 4, "Done")).rejects.toThrow(/not a Developer status/);

    const waitingSvc = service("developer", [card({ status: "Waiting" })]).board;
    await expect(waitingSvc.developerSetStatus(devCtx, repo, 4, "Todo")).rejects.toThrow(
      /card is at Waiting and cannot make this Developer transition/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("enforces one active Developer card when setting In progress through set_status", async () => {
    const { gateway, board: svc } = service("developer", [
      card({ itemId: "item-7", contentId: "content-7", number: 7, status: "In progress" }),
      card({ itemId: "item-4", contentId: "content-4", number: 4, status: "Todo" }),
    ]);

    await expect(svc.developerSetStatus(devCtx, repo, 4, "In progress")).rejects.toThrow(
      /one active Developer card/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("is developer-only", async () => {
    const { board: svc } = service("devops", [card({ status: "Todo" })]);

    await expect(svc.developerSetStatus(opsCtx, repo, 4, "In progress")).rejects.toThrow(
      /only to the Developer role/,
    );
  });

  it("blocks starting a second active card", async () => {
    const { gateway, board: svc } = service("developer", [
      card({ itemId: "item-7", contentId: "content-7", number: 7, status: "In progress" }),
      card({ itemId: "item-4", contentId: "content-4", number: 4, status: "Todo" }),
    ]);

    await expect(svc.developerStartCard(devCtx, repo, 4)).rejects.toThrow(/one active Developer card/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("hands off a started card only with an open unmerged PR into dev", async () => {
    const prUrl = "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/pull/11";
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 11,
      state: "OPEN",
      merged: false,
      baseRefName: "dev",
      headRefName: "fix/document-client-ip-header",
    };

    const result = await svc.developerHandoffCard(devCtx, repo, 4, "Implemented and verified.", prUrl);

    expect(result.status).toBe("Waiting");
    expect(gateway.comments[0]?.body).toContain("Implemented and verified.");
    expect(gateway.comments[0]?.body).toContain(prUrl);
    expect(gateway.comments[0]?.body).toContain("— developer (AI agent) · dev-account");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Waiting" }]);
  });

  it("refuses a PR based on main and does not post or change status", async () => {
    const prUrl = "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/pull/12";
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 12,
      state: "OPEN",
      merged: false,
      baseRefName: "main",
      headRefName: "docs/example",
    };

    await expect(svc.developerHandoffCard(devCtx, repo, 4, "Implemented.", prUrl)).rejects.toThrow(
      /must target dev/,
    );
    expect(gateway.statusWrites).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });

  it("refuses a card outside the selected project and a Developer calling DevOps tools", async () => {
    const { gateway, board: svc } = service("developer", [card({ project: "Other Project" })]);

    await expect(svc.developerStartCard(devCtx, repo, 4)).rejects.toThrow(/outside project Jinda Website/);
    await expect(svc.devopsCompleteCard(devCtx, repo, 4, "done")).rejects.toThrow(/only to the DevOps role/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("works in another Project value when that is the selected one", async () => {
    const { gateway, board: svc } = service("developer", [card({ project: "Other Project" })]);

    const result = await svc.developerStartCard({ ...devCtx, project: "Other Project" }, repo, 4);
    expect(result.status).toBe("In progress");
  });

  it("asks a question and returns the card to Waiting", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);

    const result = await svc.developerAskQuestion(devCtx, repo, 4, "Should the field be optional?");

    expect(result.status).toBe("Waiting");
    expect(gateway.comments[0]?.body).toContain("Should the field be optional?");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Waiting" }]);
  });
});

describe("DevOps policy", () => {
  it("returns the devops scratchpads found in scope during triage", async () => {
    const { board: svc } = service("devops", [card({ status: "Waiting" }), scratchpad()]);

    const result = await svc.triage(opsCtx);

    expect(result.scratchpads).toHaveLength(1);
    expect(result.cards).toHaveLength(1);
  });

  it("leaves finished scratchpads out of triage", async () => {
    const { board: svc } = service("devops", [
      card({ status: "Waiting" }),
      scratchpad(),
      scratchpad({ itemId: "draft-old", title: "[devops scratchpad] Jinda Website 2026-12-26", status: "Done" }),
    ]);

    const result = await svc.triage(opsCtx);

    expect(result.scratchpads.map((pad) => pad.itemId)).toEqual(["draft-scratchpad"]);
  });

  it("never returns the devops scratchpad to the Developer", async () => {
    const { board: svc } = service("developer", [card({ status: "Todo" }), scratchpad()]);

    const result = await svc.triage(devCtx);

    expect(result.cards.map((c) => c.number)).toEqual([4]);
    expect(result.scratchpads).toEqual([]);
  });

  it("returns assigned follow-up drafts but not waiting, finished, foreign, or managed drafts", async () => {
    const ordinary = (itemId: string, status: Status, assignees = [developer.login]): BoardItem => ({
      itemId,
      contentId: `${itemId}-content`,
      type: "DRAFT_ISSUE",
      title: itemId,
      body: "Question",
      status,
      project,
      assignees,
      updatedAt: "2026-12-30T00:00:00Z",
      comments: [],
    });
    const { board: svc } = service("developer", [
      ordinary("follow-up", "Requires followup"),
      ordinary("waiting", "Waiting"),
      ordinary("done", "Done"),
      ordinary("foreign", "Requires followup", [devops.login]),
      scratchpad({ status: "Requires followup", assignees: [developer.login] }),
    ]);

    const result = await svc.triage(devCtx);

    expect(result.cards.map((item) => item.title)).toEqual(["follow-up"]);
    expect(result.scratchpads).toEqual([]);
  });

  it("returns devops-owned In progress work and omits Done and Production cards", async () => {
    const { board: svc } = service("devops", [
      card({ itemId: "item-op", contentId: "content-op", number: 20, status: "In progress", assignees: [devops.login] }),
      card({ itemId: "item-done", contentId: "content-done", number: 21, status: "Done", state: "CLOSED" }),
      card({ itemId: "item-prod", contentId: "content-prod", number: 22, status: "Production", state: "CLOSED" }),
    ]);

    const result = await svc.triage(opsCtx);

    expect(result.cards.map((c) => c.number)).toEqual([20]);
  });

  it("devops_start_card sets In progress on his own card and is gated: pad must be read and list the card", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "Todo", assignees: [devops.login] }),
      scratchpad(),
    ]);

    await expect(svc.devopsStartCard(opsCtx, repo, 4)).rejects.toThrow(/read the scratchpad for/);
    expect(gateway.statusWrites).toEqual([]);

    await readPad(svc);
    const started = await svc.devopsStartCard(opsCtx, repo, 4);
    expect(started.status).toBe("In progress");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "In progress" }]);
  });

  it("devops_start_card refuses a card assigned to the developer — In progress is the developer's status", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "Todo", assignees: [developer.login] }),
      scratchpad(),
    ]);
    await readPad(svc);

    await expect(svc.devopsStartCard(opsCtx, repo, 4)).rejects.toThrow(
      /assigned to dev-account — In progress is the developer's status/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("devops_start_card adds the card's pad entry itself when it is missing", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "Todo", assignees: [devops.login] }),
      scratchpad({ body: "## Checklist\n\n### Card #5\n\n- [ ] another card" }),
    ]);
    await readPad(svc);

    const started = await svc.devopsStartCard(opsCtx, repo, 4);

    expect(started.status).toBe("In progress");
    const pad = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    expect(pad.body).toContain("### Card #4");
  });

  it("In review opens the pad and adds the card's entry when it is missing", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "Waiting" })]);

    const reviewed = await svc.devopsReviewCard(opsCtx, repo, 4);

    expect(reviewed.status).toBe("In review");
    const pad = gateway.items.find((item) => item.title.startsWith("[devops scratchpad] "))!;
    expect(pad.body).toContain("### Card #4");
  });

  it("gates In progress, Requires followup, Done and Production", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review" }),
      card({ itemId: "item-5", contentId: "content-5", number: 5, status: "In review" }),
    ]);

    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "done")).rejects.toThrow(/no scratchpad/);
    await expect(svc.devopsVerifyProduction(opsCtx, repo, 5, "live")).rejects.toThrow(/no scratchpad/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("reaches Production straight from In review, with no Done step", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review" }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [x] owed" }),
    ]);
    await readPad(svc);

    const verified = await svc.devopsVerifyProduction(opsCtx, repo, 4, "Deployed and verified live.");

    expect(verified.status).toBe("Production");
    expect(verified.state).toBe("CLOSED");
    // The card's items were ticked; the server flipped its own auto-close line.
    expect(gateway.statusWrites.map((write) => write.status)).toEqual(["Production", "Done"]);
  });

  it("reaches Done straight from In progress for devops's own operational cards", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In progress", assignees: [devops.login] }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [x] owed" }),
    ]);
    await readPad(svc);

    const completed = await svc.devopsCompleteCard(opsCtx, repo, 4, "Finished.");

    expect(completed.status).toBe("Done");
    expect(gateway.statusWrites.map((write) => write.status)).toEqual(["Done", "Done"]);
  });

  it("refuses Done while the card's pad items are unchecked", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review" }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [ ] owed on four" }),
    ]);
    await readPad(svc);

    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.")).rejects.toThrow(
      /still has 1 unchecked item\(s\) in the scratchpad/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("refuses Production while the card's pad items are unchecked", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review" }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [ ] owed on four" }),
    ]);
    await readPad(svc);

    await expect(svc.devopsVerifyProduction(opsCtx, repo, 4, "live")).rejects.toThrow(
      /still has 1 unchecked item\(s\) in the scratchpad/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("leaves the caller's items as written and flips only the auto-close line on completion", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review", assignees: [devops.login] }),
      scratchpad({
        body:
          "## Checklist\n\n### Card #4\n\n- [x] owed on four\n\n### Card #5\n\n- [ ] owed on five",
      }),
    ]);
    await readPad(svc);

    await svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.");

    const pad = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    expect(pad.body).toContain("- [x] owed on four");
    expect(pad.body).toContain("- [x] Card #4 closes automatically when the card is Done or Production");
    expect(pad.body).toContain("- [ ] owed on five");
    expect(pad.body).toContain("- [ ] Card #5 closes automatically when the card is Done or Production");
    expect(pad.status).toBe("In progress");
  });

  it("closes the pad when the only listed card is completed", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review", assignees: [developer.login] }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [x] owed on four" }),
    ]);
    await readPad(svc);

    await svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.");

    const pad = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    expect(pad.body).toContain("- [x] Card #4 closes automatically when the card is Done or Production");
    expect(pad.status).toBe("Done");
  });

  it("refuses to complete a developer-assigned card that is still In progress", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In progress", assignees: [developer.login] }),
      scratchpad({ body: "# Card #4 — Fix: sample card\n\n## Checklist\n\n- [ ] owed" }),
    ]);
    await readPad(svc);

    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "done")).rejects.toThrow(
      /In progress is the developer's status/,
    );
    await expect(svc.devopsVerifyProduction(opsCtx, repo, 4, "live")).rejects.toThrow(
      /In progress is the developer's status/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("promotes a Done card to Production on the closed card, closing the Done → Production hole", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "Done", state: "CLOSED" }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [x] owed" }),
    ]);
    await readPad(svc);

    const verified = await svc.devopsVerifyProduction(opsCtx, repo, 4, "Verified live.");

    expect(verified.status).toBe("Production");
    // Done → Production accepted on the closed card; the pad re-stamped to Done.
    expect(gateway.statusWrites.map((write) => write.status)).toEqual(["Production", "Done"]);
  });

  it("adds a closed Done card to the pad so its Production move has a card entry", async () => {
    const { board: svc } = service("devops", [
      card({ status: "Done", state: "CLOSED", number: 12, title: "Done card" }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 12,
      checklist: [{ text: "Card #12 -> Production when live", checked: false }],
    });

    expect(written.body).toContain("### Card #12");
    // The card is already Done, so its auto-close line is ticked at once.
    expect(written.body).toContain("- [x] Card #12 closes automatically when the card is Done or Production");
    expect(written.status).toBe("Done");
  });

  it("requires the scratchpad to be read in session before setting Requires followup or Done", async () => {
    const { board: svc } = service("devops", [card({ status: "In review" }), scratchpad()]);

    await expect(svc.devopsReturnCard(opsCtx, repo, 4, "Fix it.")).rejects.toThrow(/read the scratchpad for/);
    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.")).rejects.toThrow(/read the scratchpad for/);
  });

  it("requires the card to be listed in the scratchpad before setting a gated status", async () => {
    const { board: svc } = service("devops", [
      card({ status: "In review" }),
      scratchpad({ body: "## Checklist\n\n### Card #5\n\n- [ ] another card" }),
    ]);
    await readPad(svc);

    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.")).rejects.toThrow(/card #4 is not in the scratchpad/);
  });

  it("passes the gate when the card is listed, and refuses if the pad changed after reading", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await readPad(svc);
    const pad = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    pad.body = "## Checklist\n\n### Card #4\n\n- [x] changed by someone else";

    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.")).rejects.toThrow(/changed since it was last read/);
  });

  it("accepts a Done pad as the project pad — the last card of a finished working set still moves", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ status: "In review" }),
      scratchpad({ status: "Done", body: "# Card #4 — Fix: sample card\n\n## Checklist\n\n- [x] all done" }),
    ]);
    await readPad(svc);

    const completed = await svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.");

    expect(completed.status).toBe("Done");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Done" }]);
  });

  it("refuses a Developer toggling a DevOps transition through the service", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In review" }), scratchpad()]);

    await expect(svc.devopsCompleteCard(devCtx, repo, 4, "Accepted.")).rejects.toThrow(/only to the DevOps role/);
    expect(gateway.statusWrites).toEqual([]);
  });
});

describe("Card creation and editing", () => {
  it("creates an issue-backed card, assigns the caller, sets Project and Priority, and lands at Waiting", async () => {
    const { gateway, board: svc } = service("developer", []);

    const created = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "Fix: contact form rejects Italian phone numbers",
      body: "## The task\n\nThe form should accept Italian numbers.",
      priority: "High",
      assignee: "self",
    });

    expect(gateway.createdIssues).toHaveLength(1);
    expect(created.title).toContain("Fix:");
    expect(created.project).toBe(project);
    expect(created.status).toBe("Waiting");
    expect(created.assignees).toContain("dev-account");
    expect(gateway.priorities).toEqual([{ itemId: created.itemId, priority: "High" }]);
  });

  it("creates a draft item with no repository, assigned to the caller, at Waiting", async () => {
    const { gateway, board: svc } = service("developer", []);

    const created = await svc.createDraftCard(devCtx, "New Project", "New project: booking site", "## The task\n\nA booking site.", undefined, "self");

    expect(gateway.createdDrafts).toHaveLength(1);
    expect(created.type).toBe("DRAFT_ISSUE");
    expect(created.status).toBe("Waiting");
    expect(created.project).toBe("New Project");
    expect(created.assignees).toContain("dev-account");
  });

  it("sets Priority on an existing card and reads it back", async () => {
    const { gateway, board: svc } = service("developer", [card()]);

    const updated = await svc.setCardPriority(devCtx, repo, 4, "Medium");

    expect(gateway.priorities).toEqual([{ itemId: "item-4", priority: "Medium" }]);
    expect(updated.priority).toBe("Medium");
    expect(updated.itemId).toBe("item-4");
  });

  it("fails Priority verification when the write does not stick", async () => {
    const { gateway, board: svc } = service("developer", [card()]);
    gateway.setFieldValue = async (_board, _item, _field, _value) => {
      // pretend the write silently did not land
    };

    await expect(svc.setCardPriority(devCtx, repo, 4, "Medium")).rejects.toThrow(
      /expected priority Medium, read empty/,
    );
  });

  it("refuses draft tools on a managed record title — the pad and env have their own tools", async () => {
    const { board: svc } = service("devops", [scratchpad()]);

    await expect(
      svc.draftRead(opsAll, project, `[devops scratchpad] ${project}`),
    ).rejects.toThrow(/managed record/);
    await expect(
      svc.draftReply(opsAll, project, `[devops scratchpad] ${project}`, "x"),
    ).rejects.toThrow(/managed record/);
  });
});

describe("Draft conversations", () => {
  function draft(overrides: Partial<BoardItem> = {}): BoardItem {
    return {
      itemId: "draft-1",
      contentId: "DI_1",
      type: "DRAFT_ISSUE",
      title: "Change: a question for devops",
      body: "",
      status: "Waiting",
      project,
      assignees: [developer.login],
      author: developer.login,
      updatedAt: "2026-12-29T12:00:00Z",
      comments: [],
      ...overrides,
    };
  }

  it("reads a draft as dated sections, and a legacy body as one undated message", async () => {
    const { board: svc } = service("developer", [
      draft({ body: "### 2026-12-28 — dev-account\n\nFirst question.\n\n### 2026-12-29 — devops-account\n\nAnswer here." }),
    ]);

    const legacy = await service("developer", [
      draft({ itemId: "draft-2", title: "A legacy note", body: "Just one block of text." }),
    ]).board.draftRead(devCtx, project, "A legacy note");

    expect(legacy.messages).toEqual([
      { date: "", author: developer.login, body: "Just one block of text." },
    ]);

    const read = await svc.draftRead(devCtx, project, "Change: a question for devops");
    expect(read.messages).toHaveLength(2);
    expect(read.messages[0]).toEqual({ date: "2026-12-28", author: "dev-account", body: "First question." });
    expect(read.messages[1]).toEqual({ date: "2026-12-29", author: "devops-account", body: "Answer here." });
  });

  it("a newly created draft reads as one dated, authored message", async () => {
    const { board: svc } = service("devops", []);

    await svc.createDraftCard(opsAll, project, "[MCP TEST] fresh convo", "First message.", undefined, developer.login);
    const read = await svc.draftRead(opsCtx, project, "[MCP TEST] fresh convo");

    expect(read.messages).toHaveLength(1);
    expect(read.messages[0]?.author).toBe(devops.login);
    expect(read.messages[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(read.messages[0]?.body).toBe("First message.");
    expect(read.messages[0]?.signature).toBe("— devops (AI agent) · devops-account");
    expect(read.status).toBe("Requires followup");
  });

  it("appends a dated section on reply and moves the status to the other side's turn", async () => {
    const { gateway, board: svc } = service("developer", [draft({ status: "Requires followup" })]);

    const replied = await svc.draftReply(devCtx, project, "Change: a question for devops", "Here is my answer.");

    expect(replied.messages).toHaveLength(1);
    expect(replied.messages[0]?.author).toBe(developer.login);
    expect(replied.messages[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(replied.messages[0]?.body).toBe("Here is my answer.");
    expect(replied.messages[0]?.signature).toBe("— developer (AI agent) · dev-account");
    expect(replied.status).toBe("Waiting");
    expect(gateway.draftBodies.at(-1)?.body).toContain("### ");
    expect(gateway.draftBodies.at(-1)?.body).toContain("— developer (AI agent) · dev-account");
  });

  it("devops reply sets Requires followup", async () => {
    const { board: svc } = service("devops", [
      draft({ status: "Waiting", assignees: [developer.login], author: devops.login }),
    ]);

    const replied = await svc.draftReply(opsCtx, project, "Change: a question for devops", "Devops answer.");

    expect(replied.status).toBe("Requires followup");
    expect(replied.messages.at(-1)?.author).toBe(devops.login);
  });

  it("keeps the existing sections when replying", async () => {
    const { gateway, board: svc } = service("devops", [
      draft({ status: "Waiting", body: "### 2026-12-28 — dev-account\n\nFirst question." }),
    ]);

    await svc.draftReply(opsCtx, project, "Change: a question for devops", "Answer.");

    const stored = gateway.draftBodies.at(-1)?.body ?? "";
    expect(stored).toContain("First question.");
    expect(stored).toContain("Answer.");
    expect(stored.match(/^### /gm)).toHaveLength(2);
    expect(stored).toContain("\n\n---\n\n");
  });

  it("lets the author edit its own section, keeping its signature, and refuses someone else's", async () => {
    const { gateway, board: svc } = service("devops", [
      draft({
        status: "Waiting",
        body:
          "### 2026-12-28 — dev-account\n\nFirst question.\n\n— developer (AI agent) · dev-account\n\n---\n\n" +
          "### 2026-12-29 — devops-account\n\nAnswer here.\n\n— devops (AI agent) · devops-account",
      }),
    ]);

    const edited = await svc.draftEditSection(opsCtx, project, "Change: a question for devops", 1, "Corrected answer.");
    expect(edited.messages[1]).toEqual({
      date: "2026-12-29",
      author: devops.login,
      body: "Corrected answer.",
      signature: "— devops (AI agent) · devops-account",
    });
    expect(edited.messages[0]?.body).toBe("First question.");

    await expect(
      svc.draftEditSection(opsCtx, project, "Change: a question for devops", 0, "hijack"),
    ).rejects.toThrow(/written by dev-account — you may edit only your own section/);
    expect(gateway.draftBodies).toHaveLength(1);
  });

  it("refuses a developer reading a draft not assigned to it, and an out-of-range index", async () => {
    const { board: svc } = service("developer", [draft({ assignees: [devops.login] })]);

    await expect(svc.draftRead(devCtx, project, "Change: a question for devops")).rejects.toThrow(
      /not assigned to dev-account/,
    );

    const own = service("devops", [draft({ body: "### 2026-12-28 — devops-account\n\nOnly one." })]).board;
    await expect(
      own.draftEditSection(opsCtx, project, "Change: a question for devops", 5, "x"),
    ).rejects.toThrow(/has 1 section\(s\); index 5 is out of range/);
  });
});

describe("Signing", () => {
  it("signs a created card body with developer role and the authenticated login", async () => {
    const { gateway, board: svc } = service("developer", []);

    const created = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "[MCP TEST] signed card",
      body: "## The task\n\nDisposable.",
      assignee: "self",
    });

    expect(created.body).toBe("## The task\n\nDisposable.\n\n— developer (AI agent) · dev-account");
    expect(gateway.createdIssues[0]?.body).toContain("— developer (AI agent) · dev-account");
  });

  it("creates a draft as a dated, authored message section", async () => {
    const { board: svc } = service("devops", []);

    const created = await svc.createDraftCard(opsAll, "Miscellaneous", "[MCP TEST] signed draft", "## The task\n\nDisposable.", undefined, "self");

    expect(created.body).toBe(
      "### " + new Date().toISOString().slice(0, 10) + " — devops-account\n\n## The task\n\nDisposable.\n\n— devops (AI agent) · devops-account",
    );
  });

  it("does not add a second signature when the text is already signed", async () => {
    const { board: svc } = service("developer", []);
    const already = "## The task\n\nDisposable.\n\n— developer (AI agent) · dev-account";

    const created = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "[MCP TEST] already signed",
      body: already,
      assignee: "self",
    });

    expect(created.body).toBe(already);
    expect(created.body.match(/AI agent/g)).toHaveLength(1);
  });
});

describe("Create rollback and test cleanup", () => {
  it("re-applies Waiting when the item-added workflow overrides a new card to Todo", async () => {
    const { gateway, board: svc } = service("developer", []);
    const original = gateway.updateStatus.bind(gateway);
    let overrode = false;
    gateway.updateStatus = async (b, item, status) => {
      await original(b, item, status);
      if (!overrode && status === "Waiting") {
        overrode = true;
        const found = gateway.items.find((candidate) => candidate.itemId === item.itemId);
        if (found) found.status = "Todo";
      }
    };

    const created = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "[MCP TEST] workflow override",
      body: "## The task\n\nDisposable.",
      assignee: "self",
    });

    expect(overrode).toBe(true);
    expect(created.status).toBe("Waiting");
    expect(created.assignees).toContain("dev-account");
    expect(gateway.deletedIssues).toEqual([]);
  });

  it("rolls back a half-built card when assignment fails during create", async () => {
    const { gateway, board: svc } = service("developer", []);
    gateway.assignIssue = async () => {
      throw new Error("GitHub API error: Field 'id' doesn't exist on type 'Assignable'");
    };

    await expect(
      svc.createIssueCard(devCtx, {
        repository: repo,
        title: "[MCP TEST] rollback",
        body: "## The task\n\nDisposable.",
        assignee: "self",
      }),
    ).rejects.toThrow(/Assignable/);

    expect(gateway.deletedBoardItems).toHaveLength(1);
    expect(gateway.deletedIssues).toHaveLength(1);
    expect(gateway.items).toHaveLength(0);
  });

  it("polls for a newly created draft that appears in the listing after a delay", async () => {
    const { gateway, board: svc } = service("developer", []);
    const original = gateway.listProjectItems.bind(gateway);
    let calls = 0;
    gateway.listProjectItems = async (board) => {
      calls += 1;
      const items = await original(board);
      // Hide the newly created draft for the first three listings (eventual consistency).
      if (calls <= 3) return items.filter((item) => item.type !== "DRAFT_ISSUE");
      return items;
    };

    const created = await svc.createDraftCard(
      devCtx,
      "Miscellaneous",
      "[MCP TEST] eventual draft",
      "## The task\n\nDisposable.",
      undefined,
      "self",
    );

    expect(created.title).toBe("[MCP TEST] eventual draft");
    expect(created.status).toBe("Waiting");
    expect(gateway.deletedBoardItems).toEqual([]);
  });

  it("removes an issue-backed test card and deletes its backing issue", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 34, title: "Fix: sample card", contentId: "content-34", itemId: "item-34", assignees: [devops.login] }),
    ]);

    const result = await svc.deleteItem(opsCtx, { repository: repo, number: 34 });

    expect(result.deletedIssue).toBe(true);
    expect(result.removed.title).toBe("Fix: sample card");
    expect(gateway.deletedBoardItems).toEqual(["item-34"]);
    expect(gateway.deletedIssues).toEqual(["content-34"]);
    expect(gateway.items).toHaveLength(0);
  });

  it("succeeds when deleting the issue already removed the board item", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 53, title: "Fix: sample card", contentId: "content-53", itemId: "item-53", assignees: [devops.login] }),
    ]);
    const realDeleteIssue = gateway.deleteIssue.bind(gateway);
    gateway.deleteIssue = async (contentId: string) => {
      await realDeleteIssue(contentId);
      // GitHub drops the board item with the issue, so the item id is gone.
      gateway.items = gateway.items.filter((candidate) => candidate.itemId !== "item-53");
    };
    gateway.deleteBoardItem = async () => {
      throw new Error("Could not resolve to a node with the global id of 'PVTI_1'");
    };

    const result = await svc.deleteItem(opsCtx, { repository: repo, number: 53 });

    expect(result.deletedIssue).toBe(true);
    expect(gateway.items).toHaveLength(0);
  });

  it("removes a draft from the board only", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ title: "A devops note", itemId: "draft-test", contentId: "DI_test" }),
    ]);

    const result = await svc.deleteItem(opsCtx, { title: "A devops note" });

    expect(result.deletedIssue).toBe(false);
    expect(gateway.deletedBoardItems).toEqual(["draft-test"]);
    expect(gateway.deletedIssues).toEqual([]);
    expect(gateway.items).toHaveLength(0);
  });
});

describe("Scratchpad card entries", () => {
  it("creates the scratchpad draft when adding a card and fills the heading from the board", async () => {
    const { gateway, board: svc } = service("devops", [card({ number: 4, title: "Fix: sample card" })]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [
        { text: "do the thing", checked: false },
        { text: "done thing", checked: true },
      ],
    });

    expect(written.title).toBe(`[devops scratchpad] ${project}`);
    expect(written.status).toBe("In progress");
    expect(written.project).toBe(project);
    expect(written.assignees).toEqual([devops.login]);
    expect(written.body).not.toContain("## Checklist");
    expect(written.body.startsWith("### Card #4")).toBe(true);
    expect(written.body).toContain("- [ ] do the thing");
    expect(written.body).toContain("- [x] done thing");
    expect(written.body).not.toContain("#### Notes");
    expect(written.body).toContain("— devops (AI agent) · devops-account");
  });

  it("replaces one card entry and leaves the other cards alone", async () => {
    const { board: svc } = service("devops", [
      card({ number: 4, title: "Card four" }),
      card({ itemId: "item-5", contentId: "content-5", number: 5, title: "Card five" }),
      scratchpad({
        body:
          "# Card #4 — Card four\n\n## Checklist\n\n- [ ] old\n\n# Card #5 — Card five\n\n## Checklist\n\n- [ ] other",
      }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "new owed", checked: false }],
    });

    expect(written.body).toContain("### Card #4");
    expect(written.body).toContain("- [ ] new owed");
    expect(written.body).not.toContain("- [ ] old");
    expect(written.body).toContain("### Card #5");
    expect(written.body).toContain("- [ ] other");
  });

  it("refuses a card that is not in the project", async () => {
    const { board: svc } = service("devops", [card({ number: 4 })]);

    await expect(
      svc.devopsScratchpadSetCard(opsAll, {
        project,
        card: 99,
        checklist: [{ text: "owed", checked: false }],
      }),
    ).rejects.toThrow(/not a card of project/);
  });

  it("refuses a card entry with an empty checklist", async () => {
    const { board: svc } = service("devops", [card({ number: 4 })]);

    await expect(
      svc.devopsScratchpadSetCard(opsAll, {
        project,
        card: 4,
        checklist: [],
      }),
    ).rejects.toThrow(/at least one item/);
  });

  it("deletes one card entry", async () => {
    const { board: svc } = service("devops", [
      scratchpad({
        body:
          "# Card #4 — Card four\n\n## Checklist\n\n- [ ] owed\n\n# Card #5 — Card five\n\n## Checklist\n\n- [ ] other",
      }),
    ]);

    const written = await svc.devopsScratchpadDeleteCard(opsAll, { project, card: 4 });

    expect(written.body).not.toContain("Card #4");
    expect(written.body).toContain("### Card #5");
  });

  it("derives the pad status from the auto-close line, not from the caller's items", async () => {
    const { board: svc } = service("devops", [
      card({ number: 4, title: "Card four", status: "In review" }),
    ]);

    const created = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [
        { text: "still owed", checked: false },
        { text: "already done", checked: true },
      ],
    });
    expect(created.status).toBe("In progress");
    expect(created.body).toContain("- [ ] Card #4 closes automatically when the card is Done or Production");

    // Ticking every caller item is allowed at In review, but the pad stays open:
    // only the server's auto-close line decides the pad status.
    const checked = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [
        { text: "still owed", checked: true },
        { text: "already done", checked: true },
      ],
    });
    expect(checked.status).toBe("In progress");
  });

  it("lets items be ticked at any status — only Done/Production require them checked", async () => {
    const { board: svc } = service("devops", [
      card({ number: 4, title: "Card four", status: "Todo", assignees: [developer.login] }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [ ] owed" }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "owed", checked: true }],
    });

    expect(written.body).toContain("- [x] owed");
  });

  it("allows ticking the last item of a devops-owned card that is Done", async () => {
    const { board: svc } = service("devops", [
      card({ number: 4, title: "Card four", status: "Done", state: "CLOSED", assignees: [devops.login] }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [ ] owed" }),
    ]);

    const checked = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "owed", checked: true }],
    });

    expect(checked.status).toBe("Done");
  });

  it("leaves a Done pad untouched and opens a fresh In progress pad for new work", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 4, title: "Card four" }),
      scratchpad({
        status: "Done",
        body: "# Card #4 — Card four\n\n## Checklist\n\n- [x] finished",
      }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "new owed", checked: false }],
    });

    expect(written.status).toBe("In progress");
    expect(written.itemId).not.toBe("draft-scratchpad");
    const finished = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    expect(finished.status).toBe("Done");
    expect(finished.body).toContain("- [x] finished");
  });

  it("opens a new dated pad when the finished pad still holds the plain title", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 4, title: "Card four" }),
      scratchpad({ status: "Done", body: "# Card #4 — Card four\n\n## Checklist\n\n- [x] finished" }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "new batch", checked: false }],
    });

    expect(written.title).not.toBe(`[devops scratchpad] ${project}`);
    expect(written.title.startsWith(`[devops scratchpad] ${project} `)).toBe(true);
    expect(written.status).toBe("In progress");
    expect(gateway.items.filter((item) => item.title.startsWith("[devops scratchpad] "))).toHaveLength(2);
  });
});

describe("Environment record tools", () => {
  it("creates the record on the first entry and keeps it at Done", async () => {
    const { board: svc } = service("devops", []);

    const created = await svc.devopsEnvSet(opsAll, {
      project,
      environment: {
        name: "demo-production-1",
        description: "serve the public site",
        type: "prod",
        address: "203.0.113.10",
        account: "admin",
      },
    });

    expect(created.title).toBe(`[devops environment] ${project}`);
    expect(created.project).toBe(project);
    expect(created.status).toBe("Done");
    expect(created.assignees).toEqual([devops.login]);
    expect(created.body).toContain("### demo-production-1 (prod)");
  });

  it("adds and replaces an environment entry by name", async () => {
    const { board: svc } = service("devops", []);

    const first = await svc.devopsEnvSet(opsAll, {
      project,
      environment: {
        name: "demo-production-1",
        description: "serve the public site",
        type: "prod",
        address: "203.0.113.10",
        account: "admin",
      },
    });

    expect(first.body).toContain("### demo-production-1 (prod)\n\nserve the public site");
    expect(first.body).toContain("Address: 203.0.113.10");
    expect(first.body).toContain("Account: admin");

    const second = await svc.devopsEnvSet(opsAll, {
      project,
      environment: {
        name: "demo-production-1",
        description: "updated description",
        type: "prod",
        address: "203.0.113.10",
        account: "admin",
      },
    });

    expect(second.body).toContain("updated description");
    expect(second.body.match(/^### demo-production-1 \(prod\)$/gm)).toHaveLength(1);
  });

  it("deletes one environment entry and keeps the record", async () => {
    const { board: svc } = service("devops", []);

    await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "env-1", description: "review", type: "dev", address: "local", account: "irony" },
    });
    await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "env-2", description: "production", type: "prod", address: "203.0.113.10", account: "admin" },
    });

    const after = await svc.devopsEnvDelete(opsAll, { project, name: "env-1" });

    expect(after.body).not.toContain("### env-1");
    expect(after.body).toContain("### env-2");
  });

  it("removes the whole record card when the last environment entry is deleted", async () => {
    const { gateway, board: svc } = service("devops", []);

    await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "env-only", description: "only one", type: "dev", address: "local", account: "irony" },
    });
    expect(await svc.devopsEnvRead(opsAll, project)).not.toBeNull();

    await svc.devopsEnvDelete(opsAll, { project, name: "env-only" });

    expect(await svc.devopsEnvRead(opsAll, project)).toBeNull();
    expect(gateway.deletedBoardItems.length).toBe(1);
  });

  it("requires name, description, address and account", async () => {
    const { board: svc } = service("devops", []);

    await expect(
      svc.devopsEnvSet(opsAll, { project, environment: { name: "env-1" } as any }),
    ).rejects.toThrow(/description is required/);
    await expect(
      svc.devopsEnvSet(opsAll, { project, environment: { name: "env-1", description: "x", type: "dev" } as any }),
    ).rejects.toThrow(/address is required/);
    await expect(
      svc.devopsEnvSet(opsAll, {
        project,
        environment: { name: "env-1", description: "x", type: "dev", address: "local" } as any,
      }),
    ).rejects.toThrow(/account is required/);
  });

  it("creates the record card when devops_env_set is called on a project without one", async () => {
    const { gateway, board: svc } = service("devops", []);

    expect(await svc.devopsEnvRead(opsAll, project)).toBeNull();
    const created = await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "env-1", description: "review", type: "dev", address: "local", account: "irony" },
    });

    expect(created.title).toBe(`[devops environment] ${project}`);
    expect(created.status).toBe("Done");
    expect(created.project).toBe(project);
    expect(created.body).toContain("### env-1");
    expect(gateway.createdDrafts).toHaveLength(1);
  });

  it("deletes the whole environment record card", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({
        itemId: "env-1",
        contentId: "DI_env",
        title: `[devops environment] ${project}`,
        body: "### env-1\n\ndesc\n\n#### Connection\n\nAddress: local\nAccount: irony",
        status: "Done",
        project,
      }),
    ]);

    const result = await svc.devopsEnvDeleteRecord(opsAll, { project });

    expect(result.removed.title).toBe(`[devops environment] ${project}`);
    expect(gateway.deletedBoardItems).toEqual(["env-1"]);
    expect(await svc.devopsEnvRead(opsAll, project)).toBeNull();
  });

  it("reads the whole record and returns null when absent", async () => {
    const { board: svc } = service("devops", []);

    expect(await svc.devopsEnvRead(opsAll, project)).toBeNull();

    await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "demo-dev-1", description: "local checks", type: "dev", address: "local", account: "irony" },
    });
    const read = await svc.devopsEnvRead(opsAll, project);
    expect(read?.title).toBe(`[devops environment] ${project}`);
  });
});

describe("Environment record status", () => {
  it("keeps the environment record at Done when an entry is added to a record that lost its status", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({
        itemId: "env-1",
        contentId: "DI_env",
        title: `[devops environment] ${project}`,
        body: "## References\n\nProject: Jinda Website",
        status: "Todo",
        project,
      }),
    ]);

    const after = await svc.devopsEnvSet(opsAll, {
      project,
      environment: { name: "demo-production-1", description: "production checks", type: "prod", address: "local", account: "irony" },
    });

    expect(after.status).toBe("Done");
    expect(gateway.statusWrites.at(-1)).toEqual({ itemId: "env-1", status: "Done" });
  });
});

describe("board_list", () => {
  it("lists every item in the project for DevOps, drafts included, with no body or comments", async () => {
    const { board: svc } = service("devops", [
      card({ itemId: "item-4", number: 4, status: "Todo", title: "Fix: sample card" }),
      card({ itemId: "item-7", number: 7, status: "Paused" }),
      card({ itemId: "item-9", number: 9, project: "Other Project", status: "Todo" }),
      scratchpad(),
    ]);

    const { rows } = await svc.listItems(opsCtx);

    expect(rows.map((row) => row.number)).toEqual([4, 7, "-"]);
    expect(rows[2]).toMatchObject({ type: "draft", title: `[devops scratchpad] ${project}`, project });
    expect(JSON.stringify(rows)).not.toContain("body");
    expect(JSON.stringify(rows)).not.toContain("comments");
  });

  it("treats open as anything not Done or Production, and finished as exactly those two", async () => {
    const { board: svc } = service("devops", [
      card({ itemId: "item-1", contentId: "c1", number: 1, status: "Todo" }),
      card({ itemId: "item-2", contentId: "c2", number: 2, status: "Paused" }),
      card({ itemId: "item-3", contentId: "c3", number: 3, status: "In review" }),
      card({ itemId: "item-4", contentId: "c4", number: 4, status: "Done" }),
      card({ itemId: "item-5", contentId: "c5", number: 5, status: "Production" }),
      scratchpad({ itemId: "draft-open", status: "In progress" }),
      scratchpad({ itemId: "draft-closed", title: "[devops environment] Jinda Website", status: "Done" }),
    ]);

    expect((await svc.listItems(opsCtx)).rows.map((row) => row.number)).toEqual([1, 2, 3, "-"]);
    expect((await svc.listItems(opsCtx, "finished")).rows.map((row) => row.number)).toEqual([4, 5, "-"]);
    expect((await svc.listItems(opsCtx, "all")).rows).toHaveLength(7);
  });

  it("shows the Developer only their own cards, and never a devops record", async () => {
    const { board: svc } = service("developer", [
      card({ itemId: "item-4", number: 4, assignees: [developer.login] }),
      card({ itemId: "item-5", contentId: "c5", number: 5, assignees: ["Dangerson77"] }),
      scratchpad({ assignees: [developer.login] }),
      scratchpad({ itemId: "env-1", title: "[devops environment] Jinda Website", status: "Todo", assignees: [developer.login] }),
    ]);

    const { rows } = await svc.listItems(devCtx);

    expect(rows.map((row) => row.number)).toEqual([4]);
  });

  it("carries the row shape the activity check needs", async () => {
    const { board: svc } = service("devops", [card({ number: 4, status: "Todo", assignees: [developer.login] })]);

    const { rows } = await svc.listItems(opsCtx);

    expect(rows[0]).toEqual({
      type: "issue",
      number: 4,
      title: "Fix: sample card",
      status: "Todo",
      project: "Jinda Website",
      assignees: [developer.login],
      repository: repo,
      url: "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/issues/4",
    });
  });
});

describe("board_get_card misses", () => {
  it("says the issue is not on this board when it exists in the repository", async () => {
    const { gateway, board: svc } = service("devops", [card()]);
    gateway.offBoardIssues[`${repo}#99`] = { number: 99, title: "Some issue", state: "OPEN" };

    await expect(svc.getCard(opsCtx, repo, 99)).rejects.toThrow(
      /exists but is not on board Jinda-Outsourcing-Co-Ltd\/1/,
    );
  });

  it("never claims an issue does not exist when it is not visible", async () => {
    const { board: svc } = service("devops", [card()]);

    await expect(svc.getCard(opsCtx, repo, 99)).rejects.toThrow(
      /no issue Jinda-Outsourcing-Co-Ltd\/JINDA_Website#99 visible to the authenticated account/,
    );
  });

  it("keeps the outside-project message when the card is on the board elsewhere", async () => {
    const { board: svc } = service("devops", [card({ project: "Other Project" })]);

    await expect(svc.getCard(opsCtx, repo, 4)).rejects.toThrow(/outside project Jinda Website/);
  });
});

describe("Pad holds card entries only", () => {
  it("drops prose and stray headings the next time any card is set", async () => {
    const { board: svc } = service("devops", [
      card({ number: 4, title: "Card four" }),
      scratchpad({
        body:
          "## Current\n\n- some prose\n\n## Temporary — scratchpad\n\n- more prose\n\n## Checklist\n\n### Card #4\n\n- [ ] owed\n\n## Next\n\n- the next action\n\n— devops (AI agent) · someone",
      }),
    ]);

    const written = await svc.devopsScratchpadSetCard(opsAll, {
      project,
      card: 4,
      checklist: [{ text: "owed", checked: false }],
    });

    expect(written.body).not.toContain("## Current");
    expect(written.body).not.toContain("## Temporary");
    expect(written.body).not.toContain("## Next");
    expect(written.body).not.toContain("## Checklist");
    expect(written.body).not.toContain("some prose");
    expect(written.body.startsWith("### Card #4")).toBe(true);
  });

  it("drops prose when a card entry is deleted", async () => {
    const { board: svc } = service("devops", [
      scratchpad({
        body:
          "## Next\n\n- the next action\n\n### Card #4\n\n- [ ] owed\n\n### Card #5\n\n- [ ] other",
      }),
    ]);

    const written = await svc.devopsScratchpadDeleteCard(opsAll, { project, card: 4 });

    expect(written.body).not.toContain("the next action");
    expect(written.body.startsWith("### Card #5")).toBe(true);
  });
});

describe("Assignee at creation", () => {
  it("creates a devops card for the developer at Todo, not Waiting", async () => {
    const { board: svc } = service("devops", []);

    const created = await svc.createIssueCard(opsAll, {
      repository: repo,
      title: "Change: sample",
      body: "## The task\n\nDo it.",
      assignee: developer.login,
    });

    expect(created.status).toBe("Todo");
    expect(created.assignees).toEqual([developer.login]);
  });

  it("creates a devops draft at Requires followup and a developer card at Waiting", async () => {
    const { board: svc } = service("devops", []);

    const draft = await svc.createDraftCard(
      opsAll,
      "Miscellaneous",
      "Change: draft",
      "## The task\n\nDo it.",
      undefined,
      developer.login,
    );
    expect(draft.status).toBe("Requires followup");

    const dev = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "Change: developer card",
      body: "## The task\n\nDo it.",
      assignee: "self",
    });
    expect(dev.status).toBe("Waiting");
  });

  it("requires an assignee and refuses to create without one", async () => {
    const { gateway, board: svc } = service("devops", []);

    await expect(
      svc.createIssueCard(opsAll, {
        repository: repo,
        title: "Change: sample",
        body: "## The task\n\nDo it.",
      }),
    ).rejects.toThrow(/assignee is required/);
    expect(gateway.createdIssues).toHaveLength(0);
  });

  it("takes self as the authenticated account", async () => {
    const { board: svc } = service("devops", []);

    const created = await svc.createIssueCard(opsAll, {
      repository: repo,
      title: "Change: sample",
      body: "## The task\n\nDo it.",
      assignee: "self",
    });

    expect(created.assignees).toEqual([devops.login]);
    expect(created.status).toBe("Todo");
  });

  it("lets devops assign a new card to the developer, resolved to a real account", async () => {
    const { gateway, board: svc } = service("devops", []);

    const created = await svc.createIssueCard(opsAll, {
      repository: repo,
      title: "Change: sample",
      body: "## The task\n\nDo it.",
      assignee: developer.login,
    });

    expect(created.assignees).toEqual([developer.login]);
    expect(gateway.assigned.at(-1)).toMatchObject({ userLogins: [developer.login] });
  });

  it("refuses a login the repository cannot assign", async () => {
    const { gateway, board: svc } = service("devops", []);
    gateway.assignable = [devops.login];

    await expect(
      svc.createIssueCard(opsAll, {
        repository: repo,
        title: "Change: sample",
        body: "## The task\n\nDo it.",
        assignee: developer.login,
      }),
    ).rejects.toThrow(/cannot be assigned in Jinda-Outsourcing-Co-Ltd\/JINDA_Website — assignable: devops-account/);
    expect(gateway.createdIssues).toHaveLength(0);
  });

  it("refuses an unknown login", async () => {
    const { gateway, board: svc } = service("devops", []);

    await expect(
      svc.createIssueCard(opsAll, {
        repository: repo,
        title: "Change: sample",
        body: "## The task\n\nDo it.",
        assignee: "nobody-here",
      }),
    ).rejects.toThrow(/cannot be assigned in/);
    expect(gateway.createdIssues).toHaveLength(0);
  });

  it("lets a developer assign only to itself", async () => {
    const { gateway, board: svc } = service("developer", []);
    await expect(
      svc.createIssueCard(devCtx, {
        repository: repo,
        title: "Change: sample",
        body: "## The task\n\nDo it.",
        assignee: "someone-else",
      }),
    ).rejects.toThrow(/assign a card only to itself/);
    expect(gateway.createdIssues).toHaveLength(0);

    const own = await svc.createIssueCard(devCtx, {
      repository: repo,
      title: "Change: sample",
      body: "## The task\n\nDo it.",
      assignee: developer.login,
    });
    expect(own.assignees).toEqual([developer.login]);
  });

  it("applies the same assignee rule to a draft", async () => {
    const { gateway, board: svc } = service("devops", []);

    const created = await svc.createDraftCard(
      opsAll,
      "Miscellaneous",
      "Change: draft for the developer",
      "## The task\n\nDo it.",
      undefined,
      developer.login,
    );

    expect(created.assignees).toEqual([developer.login]);
    await expect(
      svc.createDraftCard(devCtx, "Miscellaneous", "Change: nope", "## The task\n\nDo it.", undefined, "someone-else"),
    ).rejects.toThrow(/assign a card only to itself/);
  });
});

describe("status changes without a comment", () => {
  it("returns a card to Requires followup with no reason, posting no comment", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 4, status: "In review", assignees: [developer.login] }),
      scratchpad({ body: "### Card #4\n\n- [ ] owed" }),
    ]);
    await readPad(svc);

    const returned = await svc.devopsReturnCard(opsCtx, repo, 4);

    expect(returned.status).toBe("Requires followup");
    expect(gateway.comments).toEqual([]);
  });

  it("completes a card with no note, closing it and posting no comment", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 4, status: "In review", assignees: [devops.login] }),
      scratchpad({ body: "### Card #4\n\n- [x] owed" }),
    ]);
    await readPad(svc);

    const completed = await svc.devopsCompleteCard(opsCtx, repo, 4);

    expect(completed.status).toBe("Done");
    expect(completed.state).toBe("CLOSED");
    expect(gateway.comments).toEqual([]);
  });

  it("still posts the comment when a note, reason or evidence is given", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 4, status: "In review", assignees: [devops.login] }),
      scratchpad({ body: "### Card #4\n\n- [x] owed" }),
    ]);
    await readPad(svc);

    await svc.devopsVerifyProduction(opsCtx, repo, 4, "Verified live.");

    expect(gateway.comments.at(-1)?.body).toContain("Verified live.");
    expect(gateway.comments.at(-1)?.body).toContain("— devops (AI agent) · devops-account");
  });
});

describe("devops_todo_card", () => {
  it("moves a Waiting card assigned to the developer to Todo and adds its pad entry", async () => {
    const { board: svc } = service("devops", [
      card({ number: 42, status: "Waiting", assignees: [developer.login] }),
      scratchpad({ body: "### Card #4\n\n- [ ] owed" }),
    ]);
    await svc.devopsReadScratchpad(opsAll, project);

    const moved = await svc.devopsTodoCard(opsAll, repo, 42);

    expect(moved.status).toBe("Todo");
    expect(moved.assignees).toEqual([developer.login]);
  });

  it("moves a card to Todo from any status except Paused", async () => {
    const { board: svc } = service("devops", [
      card({ number: 42, status: "In review", assignees: [developer.login] }),
    ]);

    expect((await svc.devopsTodoCard(opsAll, repo, 42)).status).toBe("Todo");
    expect((await svc.devopsTodoCard(opsAll, repo, 42)).status).toBe("Todo");
  });

  it("refuses to touch a Paused card", async () => {
    const { board: svc } = service("devops", [
      card({ number: 42, status: "Paused", assignees: [developer.login] }),
    ]);

    await expect(svc.devopsTodoCard(opsAll, repo, 42)).rejects.toThrow(
      /card is Paused — Paused is the operator's status; set Todo is refused/,
    );
  });

  it("moves a devops-held card to Todo too — no assignee limiter", async () => {
    const { board: svc } = service("devops", [
      card({ number: 42, status: "Waiting", assignees: [devops.login] }),
      scratchpad({ body: "### Card #4\n\n- [ ] owed" }),
    ]);
    await svc.devopsReadScratchpad(opsAll, project);

    expect((await svc.devopsTodoCard(opsAll, repo, 42)).status).toBe("Todo");
  });

  it("requires the pad to be read first", async () => {
    const { board: svc } = service("devops", [
      card({ number: 42, status: "Waiting", assignees: [developer.login] }),
      scratchpad({ body: "### Card #4\n\n- [ ] owed" }),
    ]);

    await expect(svc.devopsTodoCard(opsAll, repo, 42)).rejects.toThrow(
      /read the scratchpad for Jinda Website/,
    );
  });
});

describe("board_projects and the summary record", () => {
  it("lists every Project value with an empty summary when no record exists", async () => {
    const { gateway, board: svc } = service("devops", []);
    gateway.projects = ["Jinda Website", "BIS Website", "Miscellaneous"];

    const { projects } = await svc.listProjects(opsAll);

    expect(projects).toEqual([
      { project: "Jinda Website", open: 0, finished: 0, byStatus: {}, lastUpdated: null, summary: "", items: [] },
      { project: "BIS Website", open: 0, finished: 0, byStatus: {}, lastUpdated: null, summary: "", items: [] },
      { project: "Miscellaneous", open: 0, finished: 0, byStatus: {}, lastUpdated: null, summary: "", items: [] },
    ]);
  });

  it("rolls up open and finished counts, non-zero byStatus, items and the summary body", async () => {
    const { board: svc } = service("devops", [
      card({ itemId: "item-1", contentId: "c1", number: 1, status: "Todo", updatedAt: "2026-12-27T08:00:00Z" }),
      card({ itemId: "item-2", contentId: "c2", number: 2, status: "Waiting", assignees: [devops.login], updatedAt: "2026-12-28T11:59:22Z" }),
      card({ itemId: "item-3", contentId: "c3", number: 3, status: "Done", updatedAt: "2026-12-26T10:00:00Z" }),
      scratchpad({ itemId: "summary-1", title: `[devops summary] ${project}`, body: "A Thai company-name-check website.", status: "Done", project }),
      scratchpad({ itemId: "pad-1", title: `[devops scratchpad] ${project}`, body: "### Card #1\n\n- [ ] owed", status: "In progress", project }),
      scratchpad({ itemId: "draft-9", title: "New project: Sample", body: "text", status: "Waiting", project }),
      card({ itemId: "item-other", contentId: "c-other", number: 5, project: "BIS Website", status: "Todo" }),
    ]);
    const { projects } = await svc.listProjects(opsAll);

    expect(projects).toEqual([
      {
        project,
        open: 3,
        finished: 1,
        byStatus: { Todo: 1, Waiting: 2 },
        lastUpdated: "2026-12-28T11:59:22Z",
        summary: "A Thai company-name-check website.",
        items: [
          { number: 1, status: "Todo", assignees: [developer.login], title: "Fix: sample card" },
          { number: 2, status: "Waiting", assignees: [devops.login], title: "Fix: sample card" },
          { number: "-", status: "Waiting", assignees: [devops.login], title: "New project: Sample" },
        ],
      },
    ]);
    // devops records stay out of the items; another project is not mixed in
    const listed = JSON.stringify(projects);
    expect(listed).not.toContain("scratchpad");
    expect(listed).not.toContain("BIS Website");
  });

  it("returns the summary body for the project that has one", async () => {
    const { board: svc } = service("devops", [
      scratchpad({
        itemId: "summary-1",
        title: "[devops summary] Jinda Website",
        body: "A Thai company-name-check website.",
        status: "Done",
        project,
      }),
    ]);

    const { projects } = await svc.listProjects(opsAll);

    // The summary record is not a work item: no counts, no lastUpdated.
    expect(projects).toEqual([
      {
        project,
        open: 0,
        finished: 0,
        byStatus: {},
        lastUpdated: null,
        summary: "A Thai company-name-check website.",
        items: [],
      },
    ]);
  });

  it("creates the summary record at Done, assigned devops, in that project", async () => {
    const { gateway, board: svc } = service("devops", []);

    const { record } = await svc.devopsSummarySet(opsAll, project, "What the project is.");

    expect(record?.title).toBe(`[devops summary] ${project}`);
    expect(record?.status).toBe("Done");
    expect(record?.project).toBe(project);
    expect(record?.assignees).toEqual([devops.login]);
    expect(record?.body).toContain("What the project is.");
    expect(record?.body).toContain("— devops (AI agent)");
    expect(gateway.createdDrafts).toHaveLength(1);
  });

  it("replaces the body of an existing summary record", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({
        itemId: "summary-1",
        title: "[devops summary] Jinda Website",
        body: "old text",
      }),
    ]);

    const { record } = await svc.devopsSummarySet(opsAll, project, "new text");

    expect(record?.body).toContain("new text");
    expect(record?.body).not.toContain("old text");
    expect(gateway.draftBodies.at(-1)?.itemId).toBe("summary-1");
    expect(gateway.createdDrafts).toHaveLength(0);
  });

  it("deletes the summary record when the body is null or empty", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ itemId: "summary-1", title: "[devops summary] Jinda Website", body: "text" }),
    ]);

    const { removed } = await svc.devopsSummarySet(opsAll, project, null);

    expect(removed?.title).toBe(`[devops summary] ${project}`);
    expect(gateway.deletedBoardItems).toEqual(["summary-1"]);

    await expect(svc.devopsSummarySet(opsAll, project, null)).rejects.toThrow(
      /no summary record for Jinda Website/,
    );
  });

  it("keeps the summary out of the Developer's listing and out of the draft tools", async () => {
    const { board: svc } = service("developer", [
      scratchpad({ title: "[devops summary] Jinda Website", assignees: [developer.login] }),
    ]);

    expect((await svc.listItems(devCtx, "all")).rows).toEqual([]);
    await expect(
      svc.draftRead(opsAll, project, "[devops summary] Jinda Website"),
    ).rejects.toThrow(/managed record/);
  });
});

describe("board_delete_item", () => {
  it("lets devops delete any card, issue and board link", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 45, contentId: "content-45", itemId: "item-45", assignees: [developer.login] }),
    ]);

    const result = await svc.deleteItem(opsCtx, { repository: repo, number: 45 });

    expect(result.deletedIssue).toBe(true);
    expect(result.removed.number).toBe(45);
    expect(gateway.deletedIssues).toEqual(["content-45"]);
    expect(gateway.deletedBoardItems).toEqual(["item-45"]);
  });

  it("lets devops delete a draft by exact title", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ itemId: "draft-x", title: "Change: note", body: "text" }),
    ]);

    const result = await svc.deleteItem(opsCtx, { title: "Change: note" });

    expect(result.deletedIssue).toBe(false);
    expect(gateway.deletedBoardItems).toEqual(["draft-x"]);
  });

  it("lets the developer delete its own card but not someone else's", async () => {
    const { gateway, board: svc } = service("developer", [
      card({ number: 45, contentId: "content-45", itemId: "item-45", assignees: [developer.login] }),
      card({ number: 46, contentId: "content-46", itemId: "item-46", assignees: ["Dangerson77"] }),
    ]);

    const own = await svc.deleteItem(devCtx, { repository: repo, number: 45 });
    expect(own.deletedIssue).toBe(true);

    await expect(svc.deleteItem(devCtx, { repository: repo, number: 46 })).rejects.toThrow(
      /a developer may remove only a card or draft assigned to itself/,
    );
  });

  it("refuses managed devops records for both roles", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ itemId: "pad-1", title: "[devops scratchpad] Jinda Website" }),
    ]);

    await expect(svc.deleteItem(opsCtx, { title: "[devops scratchpad] Jinda Website" })).rejects.toThrow(
      /managed devops record/,
    );
    expect(gateway.deletedBoardItems).toEqual([]);
  });

  it("refuses a card that is not in this project", async () => {
    const { board: svc } = service("devops", [
      card({ number: 45, project: "Other Project" }),
    ]);

    await expect(svc.deleteItem(opsCtx, { repository: repo, number: 45 })).rejects.toThrow(
      /no item was found/,
    );
  });
});

describe("board_delete_item keeps the pad clean", () => {
  it("drops the deleted card's entry from the pad and leaves the others", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 45, contentId: "content-45", itemId: "item-45", assignees: [devops.login] }),
      scratchpad({ body: "### Card #45\n\n- [ ] owed\n\n---\n\n### Card #33\n\n- [ ] other" }),
    ]);

    await svc.deleteItem(opsCtx, { repository: repo, number: 45 });

    const pad = gateway.items.find((item) => item.type === "DRAFT_ISSUE")!;
    expect(pad.body).not.toContain("Card #45");
    expect(pad.body).toContain("Card #33");
  });

  it("removes the pad card when the deleted card was its only entry", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 45, contentId: "content-45", itemId: "item-45", assignees: [devops.login] }),
      scratchpad({ itemId: "pad-1", body: "### Card #45\n\n- [ ] owed" }),
    ]);

    await svc.deleteItem(opsCtx, { repository: repo, number: 45 });

    expect(gateway.deletedBoardItems).toContain("pad-1");
    expect(gateway.items.some((item) => item.type === "DRAFT_ISSUE")).toBe(false);
  });

  it("does not touch the pad when the deleted card was never listed", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 45, contentId: "content-45", itemId: "item-45", assignees: [devops.login] }),
      scratchpad({ body: "### Card #33\n\n- [ ] other" }),
    ]);

    await svc.deleteItem(opsCtx, { repository: repo, number: 45 });

    const pad = gateway.items.find((item) => item.type === "DRAFT_ISSUE")!;
    expect(pad.body).toContain("Card #33");
    expect(gateway.draftBodies).toHaveLength(0);
  });
});

describe("board_edit_comment", () => {
  it("lets the author replace their own comment, signed and read back", async () => {
    const { gateway, board: svc } = service("developer", [
      card({
        number: 46,
        assignees: [developer.login],
        comments: [{ id: "C_1", author: developer.login, body: "old text", createdAt: "2026-12-26T12:00:00Z" }],
      }),
    ]);

    const after = await svc.editComment(devCtx, repo, 46, "C_1", "corrected text");

    const comment = after.comments.find((candidate) => candidate.id === "C_1");
    expect(comment?.body).toContain("corrected text");
    expect(comment?.body).toContain("— developer (AI agent) · dev-account");
    expect(gateway.editedComments).toEqual([
      { commentId: "C_1", body: "corrected text\n\n— developer (AI agent) · dev-account" },
    ]);
  });

  it("refuses a comment authored by someone else", async () => {
    const { gateway, board: svc } = service("devops", [
      card({
        number: 46,
        assignees: [devops.login],
        comments: [{ id: "C_1", author: developer.login, body: "developer wrote this", createdAt: "2026-12-26T12:00:00Z" }],
      }),
    ]);

    await expect(svc.editComment(opsCtx, repo, 46, "C_1", "hijack")).rejects.toThrow(
      /authored by dev-account — you may edit only your own comment/,
    );
    expect(gateway.editedComments).toEqual([]);
  });

  it("refuses an unknown comment id and an empty body", async () => {
    const { gateway, board: svc } = service("developer", [
      card({
        number: 46,
        assignees: [developer.login],
        comments: [{ id: "C_1", author: developer.login, body: "old", createdAt: "2026-12-26T12:00:00Z" }],
      }),
    ]);

    await expect(svc.editComment(devCtx, repo, 46, "C_missing", "text")).rejects.toThrow(/was not found/);
    await expect(svc.editComment(devCtx, repo, 46, "C_1", "   ")).rejects.toThrow(/comment body is required/);
    expect(gateway.editedComments).toEqual([]);
  });
});

describe("board_comment and board_edit_card_body", () => {
  it("lets devops post a plain comment without changing status or assignee", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 46, status: "Waiting", assignees: [devops.login] }),
    ]);

    const after = await svc.commentCard(opsCtx, repo, 46, "Waiting on the operator's answer.");

    expect(after.status).toBe("Waiting");
    expect(after.assignees).toEqual([devops.login]);
    expect(after.comments.at(-1)?.body).toContain("Waiting on the operator's answer.");
    expect(after.comments.at(-1)?.body).toContain("— devops (AI agent) · devops-account");
    expect(gateway.statusWrites).toEqual([]);
  });

  it("lets a developer comment on its own card but not another's", async () => {
    const { board: svc } = service("developer", [
      card({ number: 46, assignees: [developer.login] }),
      card({ number: 47, contentId: "content-47", itemId: "item-47", assignees: ["Dangerson77"] }),
    ]);

    await svc.commentCard(devCtx, repo, 46, "Note for the reviewer.");
    await expect(svc.commentCard(devCtx, repo, 47, "nope")).rejects.toThrow(
      /must be assigned to dev-account/,
    );
  });

  it("edits the body of a card the caller created and refuses one created by someone else", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 46, assignees: [devops.login], author: devops.login }),
      card({ number: 42, contentId: "content-42", itemId: "item-42", assignees: [developer.login], author: developer.login }),
    ]);

    const edited = await svc.editCardBody(opsCtx, repo, 46, "## The task\n\nCorrected task text.");
    expect(edited.body).toContain("Corrected task text.");
    expect(edited.body).toContain("— devops (AI agent) · devops-account");
    expect(gateway.issueBodies.at(-1)?.itemId).toBe("item-4");

    await expect(svc.editCardBody(opsCtx, repo, 42, "changed")).rejects.toThrow(
      /was created by dev-account — you may edit only a card you created/,
    );
  });

  it("lets the developer edit the body of a card it created, and refuses a devops-created one", async () => {
    const { gateway, board: svc } = service("developer", [
      card({ number: 46, assignees: [developer.login], author: developer.login }),
      card({ number: 47, contentId: "content-47", itemId: "item-47", assignees: [developer.login], author: devops.login }),
    ]);

    const edited = await svc.editCardBody(devCtx, repo, 46, "## The task\n\nUpdated by the developer.");
    expect(edited.body).toContain("Updated by the developer.");
    expect(edited.body).toContain("— developer (AI agent) · dev-account");

    await expect(svc.editCardBody(devCtx, repo, 47, "changed")).rejects.toThrow(
      /was created by devops-account — you may edit only a card you created/,
    );
    expect(gateway.issueBodies).toHaveLength(1);
  });

  it("refuses card-body editing when the author is unknown or the body is empty", async () => {
    const { board: svc } = service("devops", [
      card({ number: 46, assignees: [devops.login], author: null }),
      card({ number: 48, contentId: "content-48", itemId: "item-48", assignees: [devops.login], author: devops.login }),
    ]);

    await expect(svc.editCardBody(opsCtx, repo, 46, "x")).rejects.toThrow(/created by an unknown account/);
    await expect(svc.commentCard(opsCtx, repo, 48, "   ")).rejects.toThrow(/comment body is required/);
    await expect(svc.editCardBody(opsCtx, repo, 48, "  ")).rejects.toThrow(/card body is required/);
  });
});

describe("devops_reassign_card", () => {
  it("replaces the assignee of an issue card and reports the previous one", async () => {
    const { gateway, board: svc } = service("devops", [
      card({ number: 42, assignees: [developer.login] }),
    ]);

    const result = await svc.devopsReassignCard(opsCtx, {
      repository: repo,
      number: 42,
      assignee: devops.login,
    });

    expect(result.previousAssignee).toBe(developer.login);
    expect(result.item.assignees).toEqual([devops.login]);
    expect(gateway.reassigned).toEqual([{ itemId: "item-4", userLogins: [devops.login] }]);
  });

  it("takes self for the authenticated devops account", async () => {
    const { board: svc } = service("devops", [card({ number: 42, assignees: [developer.login] })]);

    const result = await svc.devopsReassignCard(opsCtx, { repository: repo, number: 42, assignee: "self" });

    expect(result.item.assignees).toEqual([devops.login]);
  });

  it("reassigns a draft by exact title", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ itemId: "draft-x", title: "Change: note", assignees: [developer.login] }),
    ]);

    const result = await svc.devopsReassignCard(opsCtx, { title: "Change: note", assignee: devops.login });

    expect(result.item.assignees).toEqual([devops.login]);
    expect(gateway.reassigned).toEqual([{ itemId: "draft-x", userLogins: [devops.login] }]);
  });

  it("refuses a managed devops record, an unknown login and a card outside the project", async () => {
    const { gateway, board: svc } = service("devops", [
      scratchpad({ itemId: "pad-1", title: `[devops scratchpad] ${project}` }),
      card({ number: 42, assignees: [developer.login] }),
      card({ number: 43, contentId: "c43", itemId: "i43", project: "Other Project", assignees: [developer.login] }),
    ]);

    await expect(
      svc.devopsReassignCard(opsCtx, { title: `[devops scratchpad] ${project}`, assignee: devops.login }),
    ).rejects.toThrow(/managed devops record/);
    await expect(
      svc.devopsReassignCard(opsCtx, { repository: repo, number: 42, assignee: "nobody-here" }),
    ).rejects.toThrow(/was not found|assignable/);
    await expect(
      svc.devopsReassignCard(opsCtx, { repository: repo, number: 43, assignee: devops.login }),
    ).rejects.toThrow(/no item was found/);
    expect(gateway.reassigned).toEqual([]);
  });

  it("is devops-only", async () => {
    const { board: svc } = service("developer", [card({ number: 42, assignees: [developer.login] })]);

    await expect(
      svc.devopsReassignCard(devCtx, { repository: repo, number: 42, assignee: devops.login }),
    ).rejects.toThrow(/only to the DevOps role/);
  });
});

describe("developer_open_pull_request", () => {
  it("opens a pull request into dev from the topic branch, signed and naming the card", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);

    const result = await svc.developerOpenPullRequest(devCtx, repo, 4, {
      title: "Fix: the contact form",
      body: "Changed the form validation.",
      head: "fix/contact-form",
    });

    expect(result.pr.baseRefName).toBe("dev");
    expect(result.pr.headRefName).toBe("fix/contact-form");
    const created = gateway.createdPrs.at(-1)!;
    expect(created.base).toBe("dev");
    expect(created.body).toContain("— developer (AI agent) · dev-account");
    expect(created.body).toContain(`Card: ${repo}#4`);
  });

  it("refuses a topic branch named dev or main and an empty title or body", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);

    await expect(
      svc.developerOpenPullRequest(devCtx, repo, 4, { title: "t", body: "b", head: "dev" }),
    ).rejects.toThrow(/cannot be dev/);
    await expect(
      svc.developerOpenPullRequest(devCtx, repo, 4, { title: "t", body: "b", head: "main" }),
    ).rejects.toThrow(/cannot be main/);
    await expect(
      svc.developerOpenPullRequest(devCtx, repo, 4, { title: " ", body: "b", head: "fix/x" }),
    ).rejects.toThrow(/title is required/);
    expect(gateway.createdPrs).toEqual([]);
  });

  it("is developer-only", async () => {
    const { board: svc } = service("devops", [card({ status: "In progress" })]);

    await expect(
      svc.developerOpenPullRequest(opsCtx, repo, 4, { title: "t", body: "b", head: "fix/x" }),
    ).rejects.toThrow(/only to the Developer role/);
  });
});

describe("devops_merge_pull_request", () => {
  const prUrl = `${"https://github.com"}/${repo}/pull/43`;

  it("merges an open pull request into dev", async () => {
    const { gateway, board: svc } = service("devops", []);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 43,
      state: "OPEN",
      merged: false,
      baseRefName: "dev",
      headRefName: "fix/contact-form",
    };

    const merged = await svc.devopsMergePullRequest(opsCtx, prUrl);

    expect(merged.merged).toBe(true);
    expect(merged.baseRefName).toBe("dev");
    expect(gateway.mergedPrs).toEqual([{ url: prUrl, method: "merge" }]);
  });

  it("passes the chosen merge method through", async () => {
    const { gateway, board: svc } = service("devops", []);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 43,
      state: "OPEN",
      merged: false,
      baseRefName: "dev",
      headRefName: "fix/contact-form",
    };

    await svc.devopsMergePullRequest(opsCtx, prUrl, "squash");

    expect(gateway.mergedPrs).toEqual([{ url: prUrl, method: "squash" }]);
  });

  it("refuses a pull request into main, an already merged one, and the developer role", async () => {
    const { gateway, board: svc } = service("devops", []);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 43,
      state: "OPEN",
      merged: false,
      baseRefName: "main",
      headRefName: "fix/contact-form",
    };
    const mainUrl = prUrl;

    await expect(svc.devopsMergePullRequest(opsCtx, mainUrl)).rejects.toThrow(
      /refusing to merge into main/,
    );
    expect(gateway.mergedPrs).toEqual([]);

    gateway.prs[prUrl] = { ...gateway.prs[prUrl]!, baseRefName: "dev", merged: true, state: "CLOSED" };
    await expect(svc.devopsMergePullRequest(opsCtx, prUrl)).rejects.toThrow(/open and unmerged/);

    gateway.prs[prUrl] = { ...gateway.prs[prUrl]!, merged: false, state: "OPEN" };
    await expect(svc.devopsMergePullRequest(devCtx, prUrl)).rejects.toThrow(/only to the DevOps role/);
  });
});

describe("developer_handoff_card without a pull request", () => {
  it("hands off a card pushed straight to dev, with no PR url", async () => {
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);

    const result = await svc.developerHandoffCard(devCtx, repo, 4, "Fixed on dev (15a369a), checks pass.");

    expect(result.status).toBe("Waiting");
    expect(result.assignees).toEqual([developer.login]);
    const comment = gateway.comments.at(-1)?.body ?? "";
    expect(comment).toContain("Fixed on dev (15a369a), checks pass.");
    expect(comment).toContain("— developer (AI agent) · dev-account");
    expect(comment).not.toContain("Pull request:");
  });

  it("still verifies a given PR url, refusing a wrong base", async () => {
    const prUrl = `${"https://github.com"}/${repo}/pull/12`;
    const { gateway, board: svc } = service("developer", [card({ status: "In progress" })]);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 12,
      state: "OPEN",
      merged: false,
      baseRefName: "main",
      headRefName: "docs/example",
    };

    await expect(svc.developerHandoffCard(devCtx, repo, 4, "Report.", prUrl)).rejects.toThrow(
      /must target dev/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });
});
