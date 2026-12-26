import { describe, expect, it } from "vitest";
import { BoardService, PolicyError } from "./board-service.js";
import { readFocusMarker } from "./focus.js";
import type {
  BoardConfig,
  BoardGateway,
  BoardItem,
  CardRef,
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

  constructor(
    private readonly current: Viewer,
    items: BoardItem[],
  ) {
    this.items = items.map((item) => ({ ...item, assignees: [...item.assignees] }));
  }

  async viewer(): Promise<Viewer> {
    return this.current;
  }

  async listProjectItems(): Promise<BoardItem[]> {
    return this.items.map((item) => ({ ...item, assignees: [...item.assignees] }));
  }

  async getItem(ref: CardRef): Promise<BoardItem | undefined> {
    return this.items.find(
      (item) => item.type === "ISSUE" && item.repository === ref.repository && item.number === ref.number,
    );
  }

  async updateStatus(item: BoardItem, status: Status): Promise<void> {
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
}

const developer: Viewer = { login: "dev-account", id: "dev-id" };
const devops: Viewer = { login: "devops-account", id: "ops-id" };
const repo = "Jinda-Outsourcing-Co-Ltd/JINDA_Website";
const project = "Jinda Website";

function config(role: "developer" | "devops"): BoardConfig {
  return { role, org: "Jinda-Outsourcing-Co-Ltd", projectNumber: 1, projectName: project };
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
    body: "- [ ] Card #4",
    status: "In progress",
    project,
    assignees: [devops.login],
    updatedAt: "2026-12-26T12:00:00Z",
    comments: [],
    ...overrides,
  };
}

function service(role: "developer" | "devops", items: BoardItem[], viewer = role === "developer" ? developer : devops) {
  const gateway = new FakeGateway(viewer, items);
  return { gateway, board: new BoardService(gateway, config(role)) };
}

describe("Developer policy", () => {
  it("starts a Todo card and reads back In progress with assignee and issue state unchanged", async () => {
    const { gateway, board } = service("developer", [card({ status: "Todo" })]);

    const result = await board.developerStartCard(repo, 4);

    expect(result.status).toBe("In progress");
    expect(result.assignees).toEqual([developer.login]);
    expect(result.state).toBe("OPEN");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "In progress" }]);
  });

  it("rejects a card assigned to someone else before any mutation", async () => {
    const { gateway, board } = service("developer", [card({ status: "Todo", assignees: ["Dangerson77"] })]);

    await expect(board.developerStartCard(repo, 4)).rejects.toThrow(/assigned to dev-account/);
    expect(gateway.statusWrites).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });

  it("blocks starting a second active card", async () => {
    const { gateway, board } = service("developer", [
      card({ itemId: "item-7", contentId: "content-7", number: 7, status: "In progress" }),
      card({ itemId: "item-4", contentId: "content-4", number: 4, status: "Todo" }),
    ]);

    await expect(board.developerStartCard(repo, 4)).rejects.toThrow(/one active Developer card/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("hands off a started card only with an open unmerged PR into dev", async () => {
    const prUrl = "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/pull/11";
    const { gateway, board } = service("developer", [card({ status: "In progress" })]);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 11,
      state: "OPEN",
      merged: false,
      baseRefName: "dev",
      headRefName: "fix/document-client-ip-header",
    };

    const result = await board.developerHandoffCard(repo, 4, "Implemented and verified.", prUrl);

    expect(result.status).toBe("Waiting");
    expect(gateway.comments[0]?.body).toContain("Implemented and verified.");
    expect(gateway.comments[0]?.body).toContain(prUrl);
    expect(gateway.comments[0]?.body).toContain("— developer (AI agent) · ground-creative");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Waiting" }]);
  });

  it("refuses a PR based on main and does not post or change status", async () => {
    const prUrl = "https://github.com/Jinda-Outsourcing-Co-Ltd/JINDA_Website/pull/12";
    const { gateway, board } = service("developer", [card({ status: "In progress" })]);
    gateway.prs[prUrl] = {
      url: prUrl,
      repository: repo,
      number: 12,
      state: "OPEN",
      merged: false,
      baseRefName: "main",
      headRefName: "docs/example",
    };

    await expect(board.developerHandoffCard(repo, 4, "Implemented.", prUrl)).rejects.toThrow(
      /must target dev/,
    );
    expect(gateway.statusWrites).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });

  it("refuses a card outside the configured project and a Developer calling DevOps tools", async () => {
    const { gateway, board } = service("developer", [card({ project: "Other Project" })]);

    await expect(board.developerStartCard(repo, 4)).rejects.toThrow(/outside project Jinda Website/);
    await expect(board.devopsCompleteCard(repo, 4, "done")).rejects.toThrow(/only to the DevOps role/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("asks a question and returns the card to Waiting", async () => {
    const { gateway, board } = service("developer", [card({ status: "In progress" })]);

    const result = await board.developerAskQuestion(repo, 4, "Should the field be optional?");

    expect(result.status).toBe("Waiting");
    expect(gateway.comments[0]?.body).toContain("Should the field be optional?");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Waiting" }]);
  });
});

describe("DevOps policy", () => {
  it("returns a missing scratchpad as null instead of failing triage", async () => {
    const { board } = service("devops", [card({ status: "Waiting" })]);

    const result = await board.triage();

    expect(result.scratchpad).toBeUndefined();
    expect(result.cards).toHaveLength(1);
  });

  it("requires the project scratchpad before DevOps operations", async () => {
    const { gateway, board } = service("devops", [card({ status: "Waiting" })]);

    await expect(board.devopsReviewCard(repo, 4)).rejects.toThrow(/scratchpad/);
    await expect(board.devopsCompleteCard(repo, 4, "done")).rejects.toThrow(/scratchpad/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("requires scratchpad focus on the selected card", async () => {
    const { gateway, board } = service("devops", [card({ status: "Waiting" }), scratchpad()]);

    await expect(board.devopsReviewCard(repo, 4)).rejects.toThrow(/must focus/);
    expect(gateway.statusWrites).toEqual([]);
  });

  it("writes focus to scratchpad and then reviews a Waiting card", async () => {
    const { gateway, board } = service("devops", [card({ status: "Waiting" }), scratchpad()]);

    const written = await board.devopsWriteScratchpad("Focusing card #4", { repository: repo, number: 4 });
    expect(readFocusMarker(written.body)).toMatchObject({ repository: repo, number: 4 });
    const reviewed = await board.devopsReviewCard(repo, 4);
    expect(reviewed.status).toBe("In review");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "In review" }]);
  });

  it("returns an In review card to the Developer with Requires followup", async () => {
    const { gateway, board } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await board.devopsWriteScratchpad("Reviewing card #4", { repository: repo, number: 4 });

    const result = await board.devopsReturnCard(repo, 4, "Fix the missing test.");

    expect(result.status).toBe("Requires followup");
    expect(gateway.comments[0]?.body).toContain("Fix the missing test.");
    expect(gateway.statusWrites).toEqual([{ itemId: "item-4", status: "Requires followup" }]);
  });

  it("completes an In review card to Done and production requires Done first", async () => {
    const { gateway, board } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await board.devopsWriteScratchpad("Reviewing card #4", { repository: repo, number: 4 });

    const done = await board.devopsCompleteCard(repo, 4, "Accepted.");
    expect(done.status).toBe("Done");
    await board.devopsWriteScratchpad("Verifying production", { repository: repo, number: 4 });
    const production = await board.devopsVerifyProduction(repo, 4, "Live smoke test passed.");
    expect(production.status).toBe("Production");
  });

  it("refuses production verification before a card is Done", async () => {
    const { gateway, board } = service("devops", [card({ status: "In review" }), scratchpad()]);
    await board.devopsWriteScratchpad("Reviewing card #4", { repository: repo, number: 4 });

    await expect(board.devopsVerifyProduction(repo, 4, "Live smoke test passed.")).rejects.toThrow(
      /must be Done/,
    );
    expect(gateway.statusWrites).toEqual([]);
  });

  it("refuses a Developer toggling a DevOps transition through the service", async () => {
    const { gateway, board } = service("developer", [card({ status: "In review" }), scratchpad()]);

    await expect(board.devopsCompleteCard(repo, 4, "Accepted.")).rejects.toThrow(/only to the DevOps role/);
    expect(gateway.statusWrites).toEqual([]);
  });
});
