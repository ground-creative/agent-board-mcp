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

  constructor(
    private readonly current: Viewer,
    items: BoardItem[],
  ) {
    this.items = items.map((item) => ({ ...item, assignees: [...item.assignees] }));
  }

  async viewer(): Promise<Viewer> {
    return this.current;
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

  async updateStatus(_board: BoardTarget, item: BoardItem, status: Status): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.status = status;
    this.statusWrites.push({ itemId: found.itemId, status });
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    found.comments.push({ author: this.current.login, body, createdAt: "2026-12-26T12:00:00Z" });
    this.comments.push({ itemId: found.itemId, body });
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

  async getPullRequest(url: string): Promise<PullRequest> {
    const pr = this.prs[url];
    if (!pr) throw new Error("fake PR missing");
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
    const item: BoardItem = {
      itemId, contentId: itemId, type: "DRAFT_ISSUE", title: input.title, body: input.body,
      status: "Waiting", project: null, assignees: [], updatedAt: "", comments: [],
    };
    this.items.push(item);
    this.createdDrafts.push(input);
    return { itemId, contentId: itemId };
  }

  async setFieldValue(board: BoardTarget, item: BoardItem, field: "Project" | "Priority" | "Status", value: string): Promise<void> {
    if (field === "Status") { await this.updateStatus(board, item, value as Status); return; }
    const found = this.items.find((candidate) => candidate.itemId === item.itemId);
    if (!found) throw new Error("fake item missing");
    if (field === "Project") found.project = value;
    if (field === "Priority") this.priorities.push({ itemId: item.itemId, priority: value });
    this.fieldWrites.push({ itemId: item.itemId, field, value });
  }

  async assignIssue(contentId: string, userLogins: string[]): Promise<void> {
    const found = this.items.find((candidate) => candidate.contentId === contentId);
    if (!found) throw new Error("fake item missing");
    found.assignees = [...new Set([...found.assignees, ...userLogins])];
    this.assigned.push({ contentId, userLogins });
  }

  async updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    await this.assignIssue(item.contentId, userLogins);
  }
}

const developer: Viewer = { login: "dev-account", id: "dev-id" };
const devops: Viewer = { login: "devops-account", id: "ops-id" };
const repo = "Jinda-Outsourcing-Co-Ltd/JINDA_Website";
const project = "Jinda Website";
const board: BoardSelector = { org: "Jinda-Outsourcing-Co-Ltd", projectNumber: 1, project: "all" };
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
    body: "## Checklist\n\n### Card #4\n\n- [ ] what is still owed",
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

  it("requires project: a name or all, never omitted", async () => {
    const { board: svc } = service("developer", [card()]);

    await expect(svc.developerStartCard({ ...devCtx, project: "" }, repo, 4)).rejects.toThrow(
      /project is required/,
    );
  });

  it("treats project: all as every Project value on the board", async () => {
    const { board: svc } = service("developer", [
      card({ itemId: "item-4", number: 4, project: "Jinda Website" }),
      card({ itemId: "item-5", number: 5, project: "Other Project", assignees: [developer.login] }),
    ]);

    const result = await svc.triage(devAll);
    expect(result.cards.map((c) => c.number).sort()).toEqual([4, 5]);

    const scoped = await svc.triage(devCtx);
    expect(scoped.cards.map((c) => c.number)).toEqual([4]);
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
    expect(gateway.comments[0]?.body).toContain("— developer (AI agent) · ground-creative");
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

  it("works across projects when project is all", async () => {
    const { gateway, board: svc } = service("developer", [card({ project: "Other Project" })]);

    const result = await svc.developerStartCard(devAll, repo, 4);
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

  it("requires the project scratchpad before DevOps operations", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "Waiting" })]);

    await expect(svc.devopsReviewCard(opsCtx, repo, 4)).rejects.toThrow(/scratchpad/);
    await expect(svc.devopsCompleteCard(opsCtx, repo, 4, "done")).rejects.toThrow(/scratchpad/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("writes the complete scratchpad body and reads it back", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "Waiting" }), scratchpad()]);
    const body = "## Checklist\n\n### Card #4\n\n- [ ] review it";

    const written = await svc.devopsWriteScratchpad(opsAll, project, body);
    expect(written.body).toBe(body);
    expect(gateway.draftBodies).toEqual([{ itemId: "draft-scratchpad", body }]);

    const reviewed = await svc.devopsReviewCard(opsCtx, repo, 4);
    expect(reviewed.status).toBe("In review");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "In review" }]);
  });

  it("returns an In review card to the Developer with Requires followup", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await readPad(svc);

    const result = await svc.devopsReturnCard(opsCtx, repo, 4, "Fix the missing test.");

    expect(result.status).toBe("Requires followup");
    expect(gateway.comments[0]?.body).toContain("Fix the missing test.");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Requires followup" }]);
  });

  it("completes an In review card to Done and closes the issue, then verifies Production on the closed card", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await readPad(svc);

    const done = await svc.devopsCompleteCard(opsCtx, repo, 4, "Accepted.");
    expect(done.status).toBe("Done");
    expect(done.state).toBe("CLOSED");
    expect(gateway.closedIssues).toEqual([{ itemId: "item-4", reason: "completed" }]);

    const production = await svc.devopsVerifyProduction(opsCtx, repo, 4, "Live smoke test passed.");
    expect(production.status).toBe("Production");
    expect(production.state).toBe("CLOSED");
    // Already closed: no second close.
    expect(gateway.closedIssues).toHaveLength(1);
  });

  it("closes the issue before setting the status so the item-closed workflow cannot clobber Production", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "Done" }), scratchpad()]);
    await readPad(svc);
    const order: string[] = [];
    const originalClose = gateway.closeIssue.bind(gateway);
    const originalStatus = gateway.updateStatus.bind(gateway);
    gateway.closeIssue = async (item, reason) => { order.push("close"); await originalClose(item, reason); };
    gateway.updateStatus = async (b, item, status) => { order.push("status"); await originalStatus(b, item, status); };

    await svc.devopsVerifyProduction(opsCtx, repo, 4, "Verified live.");

    expect(order).toEqual(["close", "status"]);
  });

  it("refuses production verification before a card is Done", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await readPad(svc);

    await expect(svc.devopsVerifyProduction(opsCtx, repo, 4, "Live smoke test passed.")).rejects.toThrow(
      /must be Done/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("refuses a DevOps transition until the scratchpad has been read for that project", async () => {
    const { board: svc } = service("devops", [card({ status: "Waiting" }), scratchpad()]);

    await expect(svc.devopsReviewCard(opsCtx, repo, 4)).rejects.toThrow(/read the scratchpad for/);
  });

  it("refuses a transition when the scratchpad is stale about the board's open cards", async () => {
    const { board: svc } = service("devops", [
      card({ status: "Waiting" }),
      card({ itemId: "item-5", contentId: "content-5", number: 5, status: "Waiting", title: "Another open card" }),
      scratchpad(),
    ]);
    await readPad(svc);

    await expect(svc.devopsReviewCard(opsCtx, repo, 4)).rejects.toThrow(/card 5/);
  });

  it("refuses a transition when the scratchpad lists a card the board no longer has open", async () => {
    const { board: svc } = service("devops", [
      card({ status: "Waiting" }),
      card({ itemId: "item-5", contentId: "content-5", number: 5, status: "Waiting", state: "CLOSED" }),
      scratchpad({ body: "## Checklist\n\n### Card #4\n\n- [ ] owed\n\n### Card #5\n\n- [ ] owed" }),
    ]);
    await readPad(svc);

    await expect(svc.devopsReviewCard(opsCtx, repo, 4)).rejects.toThrow(/not open in/);
  });

  it("refuses a transition when the scratchpad changed after it was read", async () => {
    const { gateway, board: svc } = service("devops", [card({ status: "Waiting" }), scratchpad()]);
    await readPad(svc);
    const pad = gateway.items.find((item) => item.itemId === "draft-scratchpad")!;
    pad.body = "## Checklist\n\n### Card #4\n\n- [x] changed by someone else";

    await expect(svc.devopsReviewCard(opsCtx, repo, 4)).rejects.toThrow(/changed since it was last read/);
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

    const created = await svc.createDraftCard(devCtx, "New Project", "New project: booking site", "## The task\n\nA booking site.");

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
    expect(updated.itemId).toBe("item-4");
  });

  it("lets DevOps replace a draft's whole body and read it back", async () => {
    const { gateway, board: svc } = service("devops", [scratchpad()]);
    const body = "## Current\n\n- Card #4 at Waiting";

    const updated = await svc.devopsEditDraft(opsAll, project, `[devops scratchpad] ${project}`, body);

    expect(gateway.draftBodies).toEqual([{ itemId: "draft-scratchpad", body }]);
    expect(updated.body).toBe(body);
  });
});
