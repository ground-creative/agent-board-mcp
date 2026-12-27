import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { BoardService } from "./board-service.js";
import { createServer } from "./index.js";
import type { BoardGateway, BoardItem, BoardTarget, CardRef, PullRequest, Status, Viewer } from "./types.js";

const repo = "Jinda-Outsourcing-Co-Ltd/JINDA_Website";
const project = "Jinda Website";
const developer: Viewer = { login: "dev-account", id: "dev-id" };

class MinimalGateway implements BoardGateway {
  item: BoardItem = {
    itemId: "item-1",
    contentId: "content-1",
    type: "ISSUE",
    repository: repo,
    number: 1,
    title: "Change: sample",
    body: "task",
    url: `${"https://github.com"}/${repo}/issues/1`,
    state: "OPEN",
    status: "Todo",
    project,
    assignees: [developer.login],
    updatedAt: "2026-12-26T12:00:00Z",
    comments: [],
  };

  async viewer(): Promise<Viewer> {
    return developer;
  }

  async listProjectItems(_board: BoardTarget): Promise<BoardItem[]> {
    return [{ ...this.item, assignees: [...this.item.assignees] }];
  }

  async getItem(_board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined> {
    return ref.repository === repo && ref.number === 1 ? this.item : undefined;
  }

  async updateStatus(_board: BoardTarget, item: BoardItem, status: Status): Promise<void> {
    if (item.itemId !== this.item.itemId) throw new Error("unexpected item");
    this.item.status = status;
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    if (item.itemId !== this.item.itemId) throw new Error("unexpected item");
    this.item.comments.push({ author: developer.login, body, createdAt: "2026-12-26T12:00:00Z" });
  }

  async closeIssue(): Promise<void> {
    throw new Error("not used");
  }

  async updateDraftBody(): Promise<void> {
    throw new Error("not used");
  }

  async getPullRequest(): Promise<PullRequest> {
    throw new Error("not used");
  }
}

describe("MCP protocol smoke test", () => {
  it("lists only the Developer tools and calls one over MCP transport", async () => {
    const gateway = new MinimalGateway();
    const service = new BoardService(gateway, { role: "developer" });
    const server = createServer(service);
    const client = new Client({ name: "agent-board-test", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name);
      expect(names).toContain("board_triage");
      expect(names).toContain("developer_start_card");
      expect(names).toContain("developer_handoff_card");
      expect(names).not.toContain("devops_complete_card");
      expect(names).not.toContain("set_status");

      const called = await client.callTool({
        name: "developer_start_card",
        arguments: {
          org: "Jinda-Outsourcing-Co-Ltd",
          project_number: 1,
          project,
          repository: repo,
          number: 1,
        },
      });
      expect(called.isError).toBeFalsy();
      const text = called.content.find((block) => block.type === "text");
      expect(text && text.type === "text" ? text.text : "").toContain('"status": "In progress"');
      expect(gateway.item.status).toBe("In progress");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
