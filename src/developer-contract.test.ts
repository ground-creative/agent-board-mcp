import { describe, expect, it } from "vitest";
import { BoardService, signText } from "./board-service.js";
import type { BoardGateway, BoardItem, CallContext, Comment } from "./types.js";

const context: CallContext = {
  role: "developer",
  org: "example",
  projectNumber: 1,
  project: "Example",
};

function card(overrides: Partial<BoardItem> = {}): BoardItem {
  return {
    itemId: "item-1",
    contentId: "issue-1",
    type: "ISSUE",
    repository: "example/site",
    number: 1,
    title: "Fix: example",
    body: "Task",
    author: "developer",
    state: "OPEN",
    status: "Todo",
    project: "Example",
    assignees: ["developer"],
    updatedAt: "2026-12-30T00:00:00Z",
    comments: [],
    ...overrides,
  };
}

function gatewayFor(items: BoardItem[]): BoardGateway {
  const copies = items.map((item) => ({ ...item, comments: [...item.comments] }));
  return {
    viewer: async () => ({ login: "developer", id: "user-1" }),
    getItem: async (_board, ref) =>
      copies.find((item) => item.repository === ref.repository && item.number === ref.number),
    listProjectItems: async () => copies,
    projectOptions: async () => ["Example"],
    listNotifications: async (repository) => [{
      threadId: "123", repository, title: "Review requested", subjectType: "Issue",
      reason: "mention", url: null, updatedAt: "2026-12-30T00:00:00Z",
    }],
    markNotificationRead: async (_repository, _threadId) => {},
    watchRepository: async (repository) => ({ repository, subscribed: true as const }),
  } as BoardGateway;
}

function comment(number: number): Comment {
  return {
    id: `comment-${number}`,
    author: number % 2 === 0 ? "devops" : "developer",
    body: `Message ${number}`,
    createdAt: `2026-12-30T00:${String(number).padStart(2, "0")}:00Z`,
  };
}

describe("Developer card access", () => {
  it("refuses to read, prioritize, or edit cards assigned to someone else", async () => {
    const other = card({ assignees: ["someone-else"], comments: [comment(1)] });
    const service = new BoardService(gatewayFor([other]), { role: "developer" });

    await expect(service.getCard(context, "example/site", 1)).rejects.toThrow(/assigned to developer/);
    await expect(service.setCardPriority(context, "example/site", 1, "High")).rejects.toThrow(/assigned to developer/);
    await expect(service.editComment(context, "example/site", 1, "comment-1", "Changed")).rejects.toThrow(/assigned to developer/);
    await expect(service.editCardBody(context, "example/site", 1, "Changed")).rejects.toThrow(/assigned to developer/);
  });

  it("keeps the assigned-card check in addition to comment authorship", async () => {
    const other = card({ assignees: ["someone-else"], comments: [{ ...comment(1), author: "developer" }] });
    const service = new BoardService(gatewayFor([other]), { role: "developer" });

    await expect(service.editComment(context, "example/site", 1, "comment-1", "Changed")).rejects.toThrow(/assigned to developer/);
  });
});

describe("Developer notifications", () => {
  it("reads repository metadata, marks a thread read, and watches through the gateway", async () => {
    const service = new BoardService(gatewayFor([]), { role: "developer" });

    expect((await service.listNotifications(context, "example/site")).notifications[0]?.threadId).toBe("123");
    expect(await service.markNotificationRead(context, "example/site", "123")).toEqual({ threadId: "123", read: true });
    expect(await service.watchRepository(context, "example/site")).toEqual({ repository: "example/site", subscribed: true });
    await expect(service.listNotifications(context, "not-a-repository")).rejects.toThrow(/owner\/repo/);
  });

  it("does not expose notifications to DevOps in the shared service", async () => {
    const service = new BoardService(gatewayFor([]), { role: "devops" });

    await expect(service.listNotifications({ ...context, role: "devops" }, "example/site")).rejects.toThrow(/only to the Developer role/);
  });
});

describe("Server-owned signatures", () => {
  it("replaces a supplied signature from another role and account", () => {
    expect(signText("developer", "developer", "Report\n\n— devops (AI agent) · someone-else")).toBe(
      "Report\n\n— developer (AI agent) · developer",
    );
  });

  it("does not duplicate a correct signature", () => {
    expect(signText("developer", "developer", "Report\n\n— developer (AI agent) · developer")).toBe(
      "Report\n\n— developer (AI agent) · developer",
    );
  });
});
