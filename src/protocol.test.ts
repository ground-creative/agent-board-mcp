import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";

export const DEVELOPER_TOOLS = [
  "board_whoami", "board_triage", "board_get_card", "board_list", "board_projects",
  "board_notifications", "board_mark_notification_read", "board_watch_repository",
  "board_create_card", "board_create_draft", "board_set_priority", "board_comment",
  "board_edit_comment", "board_draft_read", "board_draft_reply", "board_draft_edit_section",
  "board_edit_card_body", "board_delete_item", "developer_start_card", "developer_set_status",
  "developer_ask_question", "developer_handoff_card", "developer_open_pull_request",
] as const;
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { BoardService } from "./board-service.js";
import { createServer } from "./index.js";
import { PACKAGE_VERSION } from "./version.js";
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

  async resolveUser(login: string): Promise<Viewer | undefined> {
    return login === developer.login ? developer : undefined;
  }

  async assignableUsers(): Promise<string[]> {
    return [developer.login];
  }

  async projectOptions(): Promise<string[]> {
    return [project];
  }

  async listProjectItems(_board: BoardTarget): Promise<BoardItem[]> {
    return [{ ...this.item, assignees: [...this.item.assignees] }];
  }

  async getItem(_board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined> {
    return ref.repository === repo && ref.number === 1 ? this.item : undefined;
  }

  async getIssue(): Promise<undefined> {
    return undefined;
  }

  async updateStatus(_board: BoardTarget, item: BoardItem, status: Status): Promise<void> {
    if (item.itemId !== this.item.itemId) throw new Error("unexpected item");
    this.item.status = status;
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    if (item.itemId !== this.item.itemId) throw new Error("unexpected item");
    this.item.comments.push({ id: `comment-${this.item.comments.length + 1}`, author: developer.login, body, createdAt: "2026-12-26T12:00:00Z" });
  }

  async updateComment(): Promise<void> {
    throw new Error("not used");
  }

  async closeIssue(): Promise<void> {
    throw new Error("not used");
  }

  async updateDraftBody(): Promise<void> {
    throw new Error("not used");
  }

  async updateIssueBody(): Promise<void> {
    throw new Error("not used");
  }

  async getPullRequest(): Promise<PullRequest> {
    throw new Error("not used");
  }

  async listNotifications(): Promise<[]> {
    return [];
  }

  async markNotificationRead(): Promise<void> {}

  async watchRepository(repository: string): Promise<{ repository: string; subscribed: true }> {
    return { repository, subscribed: true };
  }

  async createPullRequest(): Promise<string> {
    throw new Error("not used");
  }

  async mergePullRequest(): Promise<PullRequest> {
    throw new Error("not used");
  }

  async createIssue(): Promise<{ contentId: string; number: number; url: string }> {
    throw new Error("not used");
  }

  async addIssueToBoard(): Promise<string> {
    throw new Error("not used");
  }

  async createDraftOnBoard(): Promise<{ itemId: string; contentId: string }> {
    throw new Error("not used");
  }

  async setFieldValue(): Promise<void> {
    throw new Error("not used");
  }

  async assignIssue(): Promise<void> {
    throw new Error("not used");
  }

  async updateDraftAssignees(): Promise<void> {
    throw new Error("not used");
  }

  async replaceAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    this.item.assignees = [...userLogins];
  }

  async deleteBoardItem(): Promise<void> {
    throw new Error("not used");
  }

  async deleteIssue(): Promise<void> {
    throw new Error("not used");
  }
}

describe("MCP protocol smoke test", () => {
  it("reports the package version as its protocol version", () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(PACKAGE_VERSION).toBe(version);
  });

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
      expect([...names].sort()).toEqual([...DEVELOPER_TOOLS].sort());
      expect(names).toContain("board_triage");
      expect(names).toContain("developer_start_card");
      expect(names).toContain("developer_handoff_card");
      expect(names).toContain("developer_set_status");
      expect(names).toContain("board_draft_read");
      expect(names).toContain("board_draft_reply");
      expect(names).toContain("board_notifications");
      expect(names).toContain("board_mark_notification_read");
      expect(names).toContain("board_watch_repository");
      expect(names).not.toContain("devops_edit_draft");
      expect(names).not.toContain("devops_complete_card");
      expect(names).not.toContain("devops_reassign_card");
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
