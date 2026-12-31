import { afterEach, describe, expect, it } from "vitest";
import { GhBoardGateway } from "./github.js";

/**
 * These tests pin the GraphQL documents the real gateway sends and the shape of
 * the HTTP request it makes. Fake-gateway tests could not catch invalid field
 * selections, so `fetch` is stubbed to record each query and return a canned
 * response.
 */
interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
  headers: Record<string, string>;
}

interface Stub {
  read: () => RecordedCall[];
}

const originalFetch = globalThis.fetch;

function makeStub(
  responses: (query: string, variables: Record<string, unknown>) => unknown,
  status = 200,
): Stub {
  const calls: RecordedCall[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      query?: string;
      variables?: Record<string, unknown>;
    };
    const query = body.query ?? "";
    const variables = body.variables ?? {};
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value;
    }
    calls.push({ query, variables, headers });
    const payload = responses(query, variables);
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { read: () => calls };
}

describe("GhBoardGateway GraphQL documents", () => {
  const gateways: GhBoardGateway[] = [];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    gateways.length = 0;
  });

  function gateway(): GhBoardGateway {
    const g = new GhBoardGateway("test-token");
    gateways.push(g);
    return g;
  }

  function stub(
    responses: (query: string, variables: Record<string, unknown>) => unknown,
    status = 200,
  ): Stub {
    return makeStub(responses, status);
  }

  it("requires a token at construction", () => {
    expect(() => new GhBoardGateway("")).toThrow(/GITHUB_TOKEN is required/);
  });

  it("sends the token as a Bearer Authorization header to the GraphQL endpoint", async () => {
    const s = stub(() => ({ data: { viewer: { login: "ground-creative", id: "U_1" } } }));

    await gateway().viewer();

    const call = s.read().at(-1)!;
    expect(call.headers.authorization).toBe("Bearer test-token");
    expect(call.query).toContain("viewer");
  });

  it("reports an invalid or expired token on 401", async () => {
    stub(() => ({ message: "Bad credentials" }), 401);

    await expect(gateway().viewer()).rejects.toThrow(/GitHub token is invalid or expired/);
  });

  it("reports an HTTP failure that carries no GraphQL error", async () => {
    stub(() => ({ message: "Server Error" }), 502);

    await expect(gateway().viewer()).rejects.toThrow(/GitHub API request failed: HTTP 502/);
  });

  it("loads every card comment when the issue has more than twenty", async () => {
    let commentPages = 0;
    const s = stub((query, variables) => {
      if (query.includes("node(id: $id)")) {
        return { data: { node: { body: "Authorized full task" } } };
      }
      if (query.includes("comments(first: 100")) {
        commentPages += 1;
        const old = Array.from({ length: 20 }, (_, index) => ({
          id: `C_${index + 1}`,
          author: { login: "devops-account" },
          body: `Old question ${index + 1}`,
          createdAt: "2026-12-01T00:00:00Z",
        }));
        return {
          data: {
            repository: {
              issue: {
                comments: {
                  nodes: variables.cursor ? [] : old,
                  pageInfo: { hasNextPage: !variables.cursor, endCursor: "comment-cursor" },
                },
              },
            },
          },
        };
      }
      return {
        data: {
          organization: {
            projectV2: {
              items: {
                pageInfo: { hasNextPage: false },
                nodes: [{
                  id: "PVTI_1",
                  type: "ISSUE",
                  fieldValues: { nodes: [] },
                  content: {
                    id: "I_1",
                    number: 4,
                    title: "card",
                    body: "task",
                    state: "OPEN",
                    repository: { nameWithOwner: "example/site" },
                    assignees: { nodes: [] },
                  },
                }],
              },
            },
          },
        },
      };
    });

    const found = await gateway().getItem({ org: "example", projectNumber: 1 }, { repository: "example/site", number: 4 });

    expect(found?.comments).toHaveLength(20);
    expect(found?.body).toBe("Authorized full task");
    expect(found?.comments[0]?.body).toBe("Old question 1");
    expect(commentPages).toBe(2);
    expect(s.read().filter((call) => call.query.includes("comments(first: 100"))[1]?.variables.cursor).toBe("comment-cursor");
  });

  it("reads an issue summary by number and returns undefined when it is absent", async () => {
    const s = stub((query) => {
      if (query.includes("issue(number:")) {
        return { data: { repository: { issue: { number: 99, title: "Outside board", state: "OPEN" } } } };
      }
      return { data: {} };
    });
    const g = gateway();

    const found = await g.getIssue("Jinda-Outsourcing-Co-Ltd/JINDA_Website", 99);
    expect(found).toEqual({ number: 99, title: "Outside board", state: "OPEN" });

    const call = s.read().at(-1)!;
    expect(call.query).toContain("repository(owner: $owner, name: $name)");
    expect(call.query).toContain("issue(number: $number)");
    expect(call.variables).toMatchObject({
      owner: "Jinda-Outsourcing-Co-Ltd",
      name: "JINDA_Website",
      number: 99,
    });
  });

  it("returns undefined when the repository or issue is not visible", async () => {
    stub(() => ({
      data: { repository: null },
      errors: [{ message: "Could not resolve to a Repository" }],
    }));
    const g = gateway();

    await expect(g.getIssue("private/secret", 1)).resolves.toBeUndefined();
  });

  it("assigns an issue with a valid Assignable selection", async () => {
    const s = stub((query) => {
      if (query.includes("user(login")) return { data: { user: { id: "U_1", login: "ground-creative" } } };
      return { data: { addAssigneesToAssignable: { assignable: { id: "I_1" } } } };
    });
    const g = gateway();

    await g.assignIssue("I_1", ["ground-creative"]);

    const mutation = s.read().find((c) => c.query.includes("addAssigneesToAssignable"))!;
    expect(mutation).toBeDefined();
    expect(mutation.query).not.toMatch(/assignable\s*\{\s*id\s*\}/);
    expect(mutation.query).toContain("... on Issue { id }");
    expect(mutation.query).toContain("... on PullRequest { id }");
    expect(mutation.variables).toMatchObject({ assignableId: "I_1", assigneeIds: ["U_1"] });
  });

  it("edits a comment through updateIssueComment", async () => {
    const s = stub(() => ({ data: { updateIssueComment: { issueComment: { id: "C_1" } } } }));
    const g = gateway();

    await g.updateComment("C_1", "new text");

    const mutation = s.read().find((c) => c.query.includes("updateIssueComment"))!;
    expect(mutation).toBeDefined();
    expect(mutation.variables).toMatchObject({ id: "C_1", body: "new text" });
  });

  it("replaces an issue's assignees by removing the old ones then adding the new", async () => {
    const s = stub((query, variables) => {
      if (query.includes("user(login")) {
        const id = variables.login === "old-user" ? "U_OLD" : "U_NEW";
        return { data: { user: { id, login: variables.login } } };
      }
      if (query.includes("removeAssigneesFromAssignable")) {
        return { data: { removeAssigneesFromAssignable: { assignable: { id: "I_1" } } } };
      }
      return { data: { addAssigneesToAssignable: { assignable: { id: "I_1" } } } };
    });
    const g = gateway();

    await g.replaceAssignees(
      {
        itemId: "PVTI_1",
        contentId: "I_1",
        type: "ISSUE",
        title: "card",
        body: "",
        status: "Todo",
        project: "Jinda Website",
        assignees: ["old-user"],
        updatedAt: "",
        comments: [],
      },
      ["new-user"],
    );

    const remove = s.read().find((c) => c.query.includes("removeAssigneesFromAssignable"))!;
    expect(remove).toBeDefined();
    expect(remove.query).toContain("... on Issue { id }");
    expect(remove.variables).toMatchObject({ assignableId: "I_1", assigneeIds: ["U_OLD"] });
    const add = s.read().find((c) => c.query.includes("addAssigneesToAssignable"))!;
    expect(add).toBeDefined();
    expect(add.variables).toMatchObject({ assignableId: "I_1", assigneeIds: ["U_NEW"] });
  });

  it("replaces a draft's assignees through the full-list draft mutation", async () => {
    const s = stub((query) => {
      if (query.includes("user(login")) return { data: { user: { id: "U_NEW", login: "new-user" } } };
      return { data: { updateProjectV2DraftIssue: { draftIssue: { id: "DI_1" } } } };
    });
    const g = gateway();

    await g.replaceAssignees(
      {
        itemId: "PVTI_2",
        contentId: "DI_1",
        type: "DRAFT_ISSUE",
        title: "draft",
        body: "old",
        status: "Waiting",
        project: "Miscellaneous",
        assignees: ["old-user"],
        updatedAt: "",
        comments: [],
      },
      ["new-user"],
    );

    expect(s.read().some((c) => c.query.includes("removeAssigneesFromAssignable"))).toBe(false);
    const draft = s.read().find((c) => c.query.includes("updateProjectV2DraftIssue"))!;
    expect(draft.variables).toMatchObject({ draftId: "DI_1", assigneeIds: ["U_NEW"] });
  });

  it("updates a draft body selecting draftIssue, not projectV2DraftIssue", async () => {
    const s = stub(() => ({ data: { updateProjectV2DraftIssue: { draftIssue: { id: "DI_1" } } } }));
    const g = gateway();

    await g.updateDraftBody(
      {
        itemId: "PVTI_1",
        contentId: "DI_1",
        type: "DRAFT_ISSUE",
        title: "draft",
        body: "old",
        status: "Waiting",
        project: "Miscellaneous",
        assignees: [],
        updatedAt: "",
        comments: [],
      },
      "new body",
    );

    const mutation = s.read().find((c) => c.query.includes("updateProjectV2DraftIssue"))!;
    expect(mutation.query).toContain("draftIssue { id }");
    expect(mutation.query).not.toContain("projectV2DraftIssue");
  });

  it("creates a draft selecting projectItem and returning the DraftIssue content id", async () => {
    const s = stub((query) => {
      if (query.includes("fields(first: 50)")) {
        return {
          data: {
            organization: {
              projectV2: {
                id: "PVT_1",
                fields: {
                  nodes: [
                    { id: "F_status", name: "Status", options: [{ id: "O_wait", name: "Waiting" }] },
                  ],
                },
              },
            },
          },
        };
      }
      return {
        data: {
          addProjectV2DraftIssue: {
            projectItem: { id: "PVTI_new", content: { id: "DI_new" } },
          },
        },
      };
    });
    const g = gateway();

    const createdCard = await g.createDraftOnBoard(
      { org: "Jinda-Outsourcing-Co-Ltd", projectNumber: 1 },
      { title: "t", body: "b", assigneeIds: ["U_1"] },
    );

    expect(createdCard).toEqual({ itemId: "PVTI_new", contentId: "DI_new" });
    const mutation = s.read().find((c) => c.query.includes("addProjectV2DraftIssue"))!;
    expect(mutation.query).toContain("projectItem");
    expect(mutation.query).not.toContain("projectV2Item");
    expect(mutation.query).toContain("assigneeIds");
    expect(mutation.variables).toMatchObject({ assigneeIds: ["U_1"] });
  });

  it("removes a board item with deleteProjectV2Item and deletes an issue with deleteIssue", async () => {
    const s = stub((query) => {
      if (query.includes("fields(first: 50)")) {
        return {
          data: {
            organization: {
              projectV2: {
                id: "PVT_1",
                fields: {
                  nodes: [{ id: "F_status", name: "Status", options: [{ id: "O_wait", name: "Waiting" }] }],
                },
              },
            },
          },
        };
      }
      if (query.includes("deleteProjectV2Item")) {
        return { data: { deleteProjectV2Item: { deletedItemId: "PVTI_1" } } };
      }
      return { data: { deleteIssue: { repository: { nameWithOwner: "o/r" } } } };
    });
    const g = gateway();

    await g.deleteBoardItem({ org: "o", projectNumber: 1 }, "PVTI_1");
    await g.deleteIssue("I_1");

    const calls = s.read();
    const boardCall = calls.find((c) => c.query.includes("deleteProjectV2Item"))!;
    expect(boardCall.query).toContain("deletedItemId");
    expect(boardCall.variables).toMatchObject({ itemId: "PVTI_1" });
    const issueCall = calls.find((c) => c.query.includes("deleteIssue"))!;
    expect(issueCall.query).not.toContain("deleteProjectV2Item");
    expect(issueCall.variables).toMatchObject({ issueId: "I_1" });
  });

  it("asks for the card author on issues and the creator on drafts", () => {
    const calls: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query: string };
      calls.push(body.query);
      return new Response(
        JSON.stringify({
          data: {
            organization: {
              projectV2: {
                items: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "PVTI_1",
                      type: "ISSUE",
                      fieldValues: { nodes: [] },
                      content: {
                        id: "I_1",
                        number: 4,
                        title: "card",
                        body: "b",
                        state: "OPEN",
                        author: { login: "dev-account" },
                        assignees: { nodes: [] },
                        comments: { nodes: [] },
                      },
                    },
                    {
                      id: "PVTI_2",
                      type: "DRAFT_ISSUE",
                      fieldValues: { nodes: [] },
                      content: {
                        id: "DI_1",
                        title: "draft",
                        body: "b",
                        creator: { login: "devops-account" },
                        assignees: { nodes: [] },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const g = new GhBoardGateway("test-token");
    return g.listProjectItems({ org: "o", projectNumber: 1 }).then((items) => {
      expect(calls[0]).toContain("author { login }");
      expect(calls[0]).toContain("creator { login }");
      expect(items[0]?.author).toBe("dev-account");
      expect(items[1]?.author).toBe("devops-account");
    });
  });

  it("selects and returns the body of draft items", () => {
    const calls: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query: string };
      calls.push(body.query);
      return new Response(
        JSON.stringify({
          data: {
            organization: {
              projectV2: {
                items: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "PVTI_1",
                      type: "DRAFT_ISSUE",
                      fieldValues: { nodes: [] },
                      content: {
                        id: "DI_1",
                        title: "[devops scratchpad] Project",
                        body: "### Card #9\n- [ ] item",
                        creator: { login: "devops-account" },
                        assignees: { nodes: [] },
                      },
                    },
                  ],
                },
              },
            },
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const g = new GhBoardGateway("test-token");
    return g.listProjectItems({ org: "o", projectNumber: 1 }).then((items) => {
      expect(calls[0]).toMatch(/DraftIssue \{[^}]*\bbody\b/);
      expect(items[0]?.body).toBe("### Card #9\n- [ ] item");
    });
  });
});

describe("GhBoardGateway notifications REST API", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("lists only notification metadata and follows full REST pages", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      const page = new URL(String(input)).searchParams.get("page");
      const rows = Array.from({ length: page === "1" ? 100 : 1 }, (_, index) => ({
        id: `${page}-${index}`,
        repository: { full_name: "example/site", description: "not returned" },
        subject: { title: "Review requested", type: "Issue", url: "https://api.github.com/repos/example/site/issues/1" },
        reason: "mention",
        updated_at: "2026-12-30T00:00:00Z",
      }));
      return new Response(JSON.stringify(rows), { status: 200 });
    }) as typeof fetch;

    const result = await new GhBoardGateway("test-token").listNotifications("example/site");

    expect(result).toHaveLength(101);
    expect(result[0]).toEqual({
      threadId: "1-0",
      repository: "example/site",
      title: "Review requested",
      subjectType: "Issue",
      reason: "mention",
      url: "https://api.github.com/repos/example/site/issues/1",
      updatedAt: "2026-12-30T00:00:00Z",
    });
    expect(JSON.stringify(result)).not.toContain("not returned");
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/example/site/notifications?all=false&per_page=100&page=1",
      "https://api.github.com/repos/example/site/notifications?all=false&per_page=100&page=2",
    ]);
    expect(calls[0]?.init?.method).toBe("GET");
  });

  it("marks only a thread belonging to the selected repository", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      if (init?.method === "PATCH") return new Response(null, { status: 205 });
      return new Response(JSON.stringify({
        repository: { full_name: "example/site" }, unread: true,
      }), { status: 200 });
    }) as typeof fetch;
    const gateway = new GhBoardGateway("test-token");

    await gateway.markNotificationRead("example/site", "123");
    await expect(gateway.markNotificationRead("other/repository", "123")).rejects.toThrow(/not visible in other\/repository/);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.github.com/notifications/threads/123",
      "PATCH https://api.github.com/notifications/threads/123",
      "GET https://api.github.com/notifications/threads/123",
    ]);
  });

  it("requires GitHub to confirm the repository watch", async () => {
    let requestBody = "";
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ subscribed: true }), { status: 200 });
    }) as typeof fetch;

    await expect(new GhBoardGateway("test-token").watchRepository("example/site")).resolves.toEqual({
      repository: "example/site", subscribed: true,
    });
    expect(JSON.parse(requestBody)).toEqual({ subscribed: true, ignored: false });
  });
});

describe("GhBoardGateway pull request mutations", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("opens a pull request with createPullRequest and returns its url", async () => {
    const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query: string; variables: Record<string, unknown> };
      calls.push({ query: body.query, variables: body.variables });
      if (body.query.includes("repository(owner: $owner, name: $name) { id }")) {
        return new Response(JSON.stringify({ data: { repository: { id: "R_1" } } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ data: { createPullRequest: { pullRequest: { url: "https://github.com/o/r/pull/43", number: 43 } } } }),
        { status: 200 },
      );
    }) as typeof fetch;

    const g = new GhBoardGateway("test-token");
    const url = await g.createPullRequest({
      repository: "o/r",
      head: "fix/contact-form",
      base: "dev",
      title: "Fix: the contact form",
      body: "Changed it.",
    });

    expect(url).toBe("https://github.com/o/r/pull/43");
    const mutation = calls.find((c) => c.query.includes("createPullRequest"))!;
    expect(mutation.variables).toMatchObject({
      repositoryId: "R_1",
      headRefName: "fix/contact-form",
      baseRefName: "dev",
      title: "Fix: the contact form",
    });
  });

  it("merges a pull request with mergePullRequest and reads it back merged", async () => {
    const calls: string[] = [];
    let merged = false;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query: string; variables: Record<string, unknown> };
      calls.push(body.query);
      if (body.query.includes("mergePullRequest")) {
        merged = true;
        return new Response(JSON.stringify({ data: { mergePullRequest: { pullRequest: { id: "PR_1", merged: true } } } }), { status: 200 });
      }
      if (body.query.includes("{ id }")) {
        return new Response(JSON.stringify({ data: { repository: { pullRequest: { id: "PR_1" } } } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                url: "https://github.com/o/r/pull/43",
                number: 43,
                state: merged ? "MERGED" : "OPEN",
                merged,
                baseRefName: "dev",
                headRefName: "fix/contact-form",
              },
            },
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const g = new GhBoardGateway("test-token");
    const pr = await g.mergePullRequest("https://github.com/o/r/pull/43", "merge");

    expect(pr.merged).toBe(true);
    expect(calls.some((q) => q.includes("mergePullRequest"))).toBe(true);
    expect(calls.some((q) => q.includes("mergeMethod"))).toBe(true);
  });
});
