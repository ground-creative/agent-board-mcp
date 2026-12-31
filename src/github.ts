import type {
  BoardGateway,
  BoardItem,
  BoardNotification,
  BoardTarget,
  CardRef,
  Comment,
  CreatedCard,
  IssueSummary,
  NewDraftCard,
  NewIssueCard,
  PullRequest,
  Viewer,
} from "./types.js";
import { parsePullRequestUrl } from "./types.js";

const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";
const GITHUB_REST_URL = "https://api.github.com";

const ITEMS_QUERY = `
query($cursor: String, $org: String!, $projectNumber: Int!) {
  organization(login: $org) {
    projectV2(number: $projectNumber) {
      items(first: 50, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          type
          fieldValues(first: 30) {
            nodes {
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                field { ... on ProjectV2SingleSelectField { name } }
              }
            }
          }
          content {
            ... on Issue {
              id
              number
              title
              url
              state
              updatedAt
              author { login }
              repository { nameWithOwner }
              assignees(first: 10) { nodes { login } }
            }
            ... on DraftIssue {
              id
              title
              body
              updatedAt
              creator { login }
              assignees(first: 10) { nodes { login } }
            }
          }
        }
      }
    }
  }
}`;

const VIEWER_QUERY = `
query {
  viewer {
    login
    id
  }
}`;

const ISSUE_CONTENT_QUERY = `
query($id: ID!) {
  node(id: $id) {
    ... on Issue { body }
  }
}`;

const COMMENTS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      comments(first: 100, after: $cursor) {
        nodes { id author { login } body createdAt }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const ISSUE_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number
      title
      state
    }
  }
}`;

const UPDATE_STATUS_MUTATION = `
mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $projectId,
    itemId: $itemId,
    fieldId: $fieldId,
    value: { singleSelectOptionId: $optionId }
  }) {
    projectV2Item { id }
  }
}`;

const COMMENT_MUTATION = `
mutation($subjectId: ID!, $body: String!) {
  addComment(input: { subjectId: $subjectId, body: $body }) {
    commentEdge { node { url } }
  }
}`;

const UPDATE_COMMENT_MUTATION = `
mutation($id: ID!, $body: String!) {
  updateIssueComment(input: { id: $id, body: $body }) {
    issueComment { id }
  }
}`;

const CLOSE_ISSUE_MUTATION = `
mutation($issueId: ID!, $stateReason: IssueClosedStateReason) {
  closeIssue(input: { issueId: $issueId, stateReason: $stateReason }) {
    issue { id state stateReason }
  }
}`;

const DRAFT_BODY_MUTATION = `
mutation($draftId: ID!, $body: String!) {
  updateProjectV2DraftIssue(input: { draftIssueId: $draftId, body: $body }) {
    draftIssue { id }
  }
}`;

const ISSUE_BODY_MUTATION = `
mutation($issueId: ID!, $body: String!) {
  updateIssue(input: { id: $issueId, body: $body }) {
    issue { id }
  }
}`;

const PROJECT_META_QUERY = `
query($org: String!, $projectNumber: Int!) {
  organization(login: $org) {
    projectV2(number: $projectNumber) {
      id
      fields(first: 50) {
        nodes {
          ... on ProjectV2SingleSelectField {
            id
            name
            options { id name }
          }
        }
      }
    }
  }
}`;

const REPOSITORY_QUERY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { id }
}`;

const CREATE_ISSUE_MUTATION = `
mutation($repositoryId: ID!, $title: String!, $body: String) {
  createIssue(input: { repositoryId: $repositoryId, title: $title, body: $body }) {
    issue { id number url }
  }
}`;

const ADD_ISSUE_MUTATION = `
mutation($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
    item { id }
  }
}`;

const CREATE_DRAFT_MUTATION = `
mutation($projectId: ID!, $title: String!, $body: String, $assigneeIds: [ID!]) {
  addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body, assigneeIds: $assigneeIds }) {
    projectItem {
      id
      content { ... on DraftIssue { id } }
    }
  }
}`;

const DELETE_BOARD_ITEM_MUTATION = `
mutation($projectId: ID!, $itemId: ID!) {
  deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
    deletedItemId
  }
}`;

const DELETE_ISSUE_MUTATION = `
mutation($issueId: ID!) {
  deleteIssue(input: { issueId: $issueId }) {
    repository { nameWithOwner }
  }
}`;

const FIELD_VALUE_MUTATION = `
mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $projectId, itemId: $itemId, fieldId: $fieldId,
    value: { singleSelectOptionId: $optionId }
  }) { projectV2Item { id } }
}`;

const USER_QUERY = `
query($login: String!) { user(login: $login) { id login } }`;

const ASSIGNABLE_USERS_QUERY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 100) { nodes { login } }
  }
}`;

interface GraphQlError {
  message?: string;
}

interface GraphQlResponse<T> {
  data?: T;
  errors?: GraphQlError[];
}

interface RawComment {
  id: string;
  author: { login: string } | null;
  body: string;
  createdAt: string;
}

interface CommentConnection {
  repository?: {
    issue?: {
      comments?: {
        nodes: RawComment[];
        pageInfo: { hasNextPage: boolean; endCursor?: string | null };
      };
    } | null;
  } | null;
}

interface RawItemNode {
  id: string;
  type: "ISSUE" | "DRAFT_ISSUE";
  fieldValues: {
    nodes: Array<{
      name?: string;
      field?: { name?: string };
    }>;
  };
  content?: {
    id?: string;
    number?: number;
    title?: string;
    body?: string;
    url?: string;
    state?: "OPEN" | "CLOSED";
    updatedAt?: string;
    author?: { login?: string } | null;
    creator?: { login?: string } | null;
    repository?: { nameWithOwner?: string };
    assignees?: { nodes: Array<{ login: string }> };
    comments?: {
      nodes: RawComment[];
      pageInfo?: { hasNextPage: boolean; endCursor?: string | null };
    };
  };
}

interface ProjectMeta {
  organization?: {
    projectV2?: {
      id: string;
      fields: {
        nodes: Array<{
          id?: string;
          name?: string;
          options?: Array<{ id: string; name: string }>;
        }>;
      };
    };
  };
}

interface ItemConnection {
  organization?: {
    projectV2?: {
      items: {
        pageInfo: { hasNextPage: boolean; endCursor?: string };
        nodes: RawItemNode[];
      };
    };
  };
}

function errorText(errors: GraphQlError[] | undefined): string {
  return (errors ?? [])
    .map((error) => error.message)
    .filter((message): message is string => Boolean(message))
    .join("; ");
}

export class GhBoardGateway implements BoardGateway {
  private metaCache = new Map<
    string,
    {
      projectId: string;
      statusFieldId: string;
      statusOptions: Map<string, string>;
      singleSelectFields: Map<string, { fieldId: string; options: Map<string, string> }>;
    }
  >();

  /**
   * @param token GitHub token sent as `Authorization: Bearer`. Defaults to
   * `GITHUB_TOKEN`, so the MCP server reads it from its `env` block.
   */
  constructor(private readonly token: string | undefined = process.env.GITHUB_TOKEN) {
    if (!token) {
      throw new Error(
        "GITHUB_TOKEN is required — set it in the MCP server env with repo, project and read:org scopes",
      );
    }
  }

  private async runRest<T>(
    path: string,
    method: "GET" | "PATCH" | "PUT",
    body?: Record<string, unknown>,
  ): Promise<T | undefined> {
    let response: Response;
    try {
      response = await fetch(new URL(path, GITHUB_REST_URL), {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "agent-board-mcp",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "request failed";
      throw new Error(`GitHub API request failed: ${detail}`);
    }
    if (response.status === 401) throw new Error("GitHub token is invalid or expired");
    if (!response.ok) throw new Error(`GitHub API request failed: HTTP ${response.status}`);
    if (response.status === 204 || response.status === 205) return undefined;
    const text = await response.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error("GitHub API returned malformed JSON");
    }
  }

  private async runGraphQlRaw<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<GraphQlResponse<T>> {
    let response: Response;
    try {
      response = await fetch(GITHUB_GRAPHQL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
          "User-Agent": "agent-board-mcp",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "request failed";
      throw new Error(`GitHub API request failed: ${detail}`);
    }

    if (response.status === 401) {
      throw new Error("GitHub token is invalid or expired");
    }
    const text = await response.text();
    let parsed: GraphQlResponse<T>;
    try {
      parsed = JSON.parse(text) as GraphQlResponse<T>;
    } catch {
      if (!response.ok) {
        throw new Error(`GitHub API request failed: HTTP ${response.status}`);
      }
      throw new Error("GitHub API returned malformed JSON");
    }
    if (!response.ok && !parsed.errors?.length) {
      throw new Error(`GitHub API request failed: HTTP ${response.status}`);
    }
    return parsed;
  }

  private async runGraphQl<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const response = await this.runGraphQlRaw<T>(query, variables);
    if (response.errors?.length) {
      throw new Error(`GitHub API error: ${errorText(response.errors)}`);
    }
    if (!response.data) {
      throw new Error("GitHub API returned no data");
    }
    return response.data;
  }

  /**
   * Read a repository issue by number. A missing issue, a repository the
   * authenticated account cannot read, and a GraphQL NOT_FOUND all return
   * undefined — the caller cannot tell them apart, and must not claim to.
   */
  async getIssue(repository: string, number: number): Promise<IssueSummary | undefined> {
    const [owner, name] = repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    let response: GraphQlResponse<{
      repository?: { issue?: { number?: number; title?: string; state?: "OPEN" | "CLOSED" } | null } | null;
    }>;
    try {
      response = await this.runGraphQlRaw(ISSUE_QUERY, { owner, name, number });
    } catch {
      return undefined;
    }
    if (response.errors?.length && !response.data) return undefined;
    const issue = response.data?.repository?.issue;
    if (!issue || typeof issue.number !== "number" || typeof issue.title !== "string") return undefined;
    return {
      number: issue.number,
      title: issue.title,
      state: issue.state === "CLOSED" ? "CLOSED" : "OPEN",
    };
  }

  async resolveUser(login: string): Promise<Viewer | undefined> {
    const trimmed = login.trim();
    if (!trimmed) throw new Error("login is required");
    const data = await this.runGraphQl<{ user?: { id?: string; login?: string } | null }>(USER_QUERY, {
      login: trimmed,
    });
    if (!data.user?.id || !data.user.login) return undefined;
    return { login: data.user.login, id: data.user.id };
  }

  async assignableUsers(repository: string): Promise<string[]> {
    const [owner, name] = repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    const data = await this.runGraphQl<{
      repository?: { assignableUsers?: { nodes?: Array<{ login?: string }> } } | null;
    }>(ASSIGNABLE_USERS_QUERY, { owner, name });
    const nodes = data.repository?.assignableUsers?.nodes ?? [];
    return nodes.map((node) => node.login).filter((login): login is string => Boolean(login));
  }

  async viewer(): Promise<Viewer> {
    const data = await this.runGraphQl<{ viewer?: Viewer }>(VIEWER_QUERY, {});
    if (!data.viewer?.login || !data.viewer.id) {
      throw new Error("GitHub API did not return the authenticated viewer");
    }
    return data.viewer;
  }

  private toItem(raw: RawItemNode): BoardItem | undefined {
    if (!raw.content || raw.type !== "ISSUE" && raw.type !== "DRAFT_ISSUE") {
      return undefined;
    }
    const statusNode = raw.fieldValues.nodes.find(
      (value) => value.field?.name === "Status" && typeof value.name === "string",
    );
    const projectNode = raw.fieldValues.nodes.find(
      (value) => value.field?.name === "Project" && typeof value.name === "string",
    );
    const priorityNode = raw.fieldValues.nodes.find(
      (value) => value.field?.name === "Priority" && typeof value.name === "string",
    );
    const assignees = raw.content.assignees?.nodes.map((node) => node.login) ?? [];
    const comments: Comment[] =
      raw.content.comments?.nodes.map((node) => ({
        id: node.id,
        author: node.author?.login ?? "ghost",
        body: node.body,
        createdAt: node.createdAt,
      })) ?? [];

    const repository = raw.content.repository?.nameWithOwner;
    const author = raw.content.author?.login ?? raw.content.creator?.login ?? null;

    return {
      itemId: raw.id,
      contentId: raw.content.id ?? "",
      type: raw.type,
      ...(repository !== undefined ? { repository } : {}),
      ...(raw.content.number !== undefined ? { number: raw.content.number } : {}),
      title: raw.content.title ?? "",
      body: raw.content.body ?? "",
      author,
      ...(raw.content.url !== undefined ? { url: raw.content.url } : {}),
      ...(raw.content.state !== undefined ? { state: raw.content.state } : {}),
      status: (statusNode?.name as BoardItem["status"]) ?? null,
      project: projectNode?.name ?? null,
      priority: priorityNode?.name ?? null,
      assignees,
      updatedAt: raw.content.updatedAt ?? "",
      comments,
    };
  }

  async listProjectItems(board: BoardTarget): Promise<BoardItem[]> {
    const items: BoardItem[] = [];
    let cursor: string | null = null;
    for (;;) {
      const data: ItemConnection = await this.runGraphQl<ItemConnection>(ITEMS_QUERY, {
        cursor: cursor ?? "",
        org: board.org,
        projectNumber: board.projectNumber,
      });
      const connection = data.organization?.projectV2?.items;
      if (!connection) {
        throw new Error(
          `Project ${board.org}/${board.projectNumber} was not accessible`,
        );
      }
      for (const node of connection.nodes) {
        const item = this.toItem(node);
        if (item) items.push(item);
      }
      if (!connection.pageInfo.hasNextPage) break;
      if (!connection.pageInfo.endCursor) {
        throw new Error("GitHub returned hasNextPage without an endCursor");
      }
      cursor = connection.pageInfo.endCursor;
    }
    return items;
  }

  private async allComments(repository: string, number: number): Promise<Comment[]> {
    const [owner, name] = repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    const comments: Comment[] = [];
    let cursor: string | null = null;
    for (;;) {
      const data: CommentConnection = await this.runGraphQl<CommentConnection>(
        COMMENTS_QUERY,
        { owner, name, number, cursor },
      );
      const page = data.repository?.issue?.comments;
      if (!page) throw new Error(`could not read comments for ${repository}#${number}`);
      comments.push(...page.nodes.map((node: RawComment) => ({
        id: node.id,
        author: node.author?.login ?? "ghost",
        body: node.body,
        createdAt: node.createdAt,
      })));
      if (!page.pageInfo.hasNextPage) return comments;
      if (!page.pageInfo.endCursor) throw new Error("GitHub returned hasNextPage without an endCursor");
      cursor = page.pageInfo.endCursor;
    }
  }

  async getItem(board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined> {
    const matches = (await this.listProjectItems(board)).filter(
      (item) =>
        item.type === "ISSUE" &&
        item.repository === ref.repository &&
        item.number === ref.number,
    );
    if (matches.length === 0) return undefined;
    if (matches.length > 1) {
      throw new Error(`card ${ref.repository}#${ref.number} appears more than once on the board`);
    }
    const item = matches[0]!;
    const content = await this.runGraphQl<{ node?: { body?: string } | null }>(
      ISSUE_CONTENT_QUERY,
      { id: item.contentId },
    );
    item.body = content.node?.body ?? "";
    item.comments = await this.allComments(ref.repository, ref.number);
    return item;
  }

  async listNotifications(repository: string): Promise<BoardNotification[]> {
    const [owner, name] = repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    const notifications: BoardNotification[] = [];
    for (let page = 1; ; page += 1) {
      const rows = await this.runRest<Array<{
        id: string;
        repository: { full_name: string };
        subject: { title: string; type: string; url: string | null };
        reason: string;
        updated_at: string;
      }>>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/notifications?all=false&per_page=100&page=${page}`, "GET");
      if (!rows) return notifications;
      for (const row of rows) {
        notifications.push({
          threadId: row.id,
          repository: row.repository.full_name,
          title: row.subject.title,
          subjectType: row.subject.type,
          reason: row.reason,
          url: row.subject.url,
          updatedAt: row.updated_at,
        });
      }
      if (rows.length < 100) return notifications;
    }
  }

  async markNotificationRead(repository: string, threadId: string): Promise<void> {
    if (!/^\d+$/.test(threadId)) throw new Error("thread_id must be a positive integer string");
    const thread = await this.runRest<{ repository?: { full_name?: string }; unread?: boolean }>(
      `/notifications/threads/${threadId}`,
      "GET",
    );
    if (thread?.repository?.full_name !== repository) {
      throw new Error(`notification thread ${threadId} is not visible in ${repository}`);
    }
    if (thread.unread === false) return;
    await this.runRest(`/notifications/threads/${threadId}`, "PATCH");
  }

  async watchRepository(repository: string): Promise<{ repository: string; subscribed: true }> {
    const [owner, name] = repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    const result = await this.runRest<{ subscribed?: boolean }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/subscription`,
      "PUT",
      { subscribed: true, ignored: false },
    );
    if (result?.subscribed !== true) throw new Error("GitHub did not confirm the repository subscription");
    return { repository, subscribed: true };
  }

  private async projectMeta(board: BoardTarget): Promise<{
    projectId: string;
    statusFieldId: string;
    statusOptions: Map<string, string>;
    singleSelectFields: Map<string, { fieldId: string; options: Map<string, string> }>;
  }> {
    const key = `${board.org}/${board.projectNumber}`;
    const cached = this.metaCache.get(key);
    if (cached) return cached;
    const data = await this.runGraphQl<ProjectMeta>(PROJECT_META_QUERY, {
      org: board.org,
      projectNumber: board.projectNumber,
    });
    const project = data.organization?.projectV2;
    if (!project) throw new Error("Project was not accessible");
    const statusField = project.fields.nodes.find(
      (field) => field.name === "Status",
    );
    if (!statusField?.id) throw new Error("Project has no Status field");
    const options = new Map<string, string>();
    for (const option of statusField.options ?? []) {
      options.set(option.name, option.id);
    }
    if (options.size === 0) throw new Error("Project Status field has no options");
    const singleSelectFields = new Map<string, { fieldId: string; options: Map<string, string> }>();
    for (const field of project.fields.nodes) {
      if (!field.id || !field.name) continue;
      const fieldOptions = new Map<string, string>();
      for (const option of field.options ?? []) fieldOptions.set(option.name, option.id);
      singleSelectFields.set(field.name, { fieldId: field.id, options: fieldOptions });
    }
    const meta = {
      projectId: project.id,
      statusFieldId: statusField.id,
      statusOptions: options,
      singleSelectFields,
    };
    this.metaCache.set(key, meta);
    return meta;
  }

  async updateStatus(board: BoardTarget, item: BoardItem, status: BoardItem["status"]): Promise<void> {
    if (!status) throw new Error("status is required");
    const meta = await this.projectMeta(board);
    const optionId = meta.statusOptions.get(status);
    if (!optionId) {
      throw new Error(`Project status ${status} is not configured on the board`);
    }
    await this.runGraphQl(UPDATE_STATUS_MUTATION, {
      projectId: meta.projectId,
      itemId: item.itemId,
      fieldId: meta.statusFieldId,
      optionId,
    });
  }

  async createIssue(input: NewIssueCard): Promise<{ contentId: string; number: number; url: string }> {
    const [owner, name] = input.repository.split("/");
    const repoData = await this.runGraphQl<{ repository?: { id: string } }>(REPOSITORY_QUERY, { owner, name });
    if (!repoData.repository?.id) throw new Error(`Repository ${input.repository} is not accessible`);
    const created = await this.runGraphQl<{
      createIssue?: { issue?: { id?: string; number?: number; url?: string } };
    }>(CREATE_ISSUE_MUTATION, { repositoryId: repoData.repository.id, title: input.title, body: input.body });
    const issue = created.createIssue?.issue;
    if (!issue?.id || issue.number === undefined || !issue.url) throw new Error("GitHub did not create the issue");
    return { contentId: issue.id, number: issue.number, url: issue.url };
  }

  async addIssueToBoard(board: BoardTarget, contentId: string): Promise<string> {
    const meta = await this.projectMeta(board);
    const added = await this.runGraphQl<{ addProjectV2ItemById?: { item?: { id?: string } } }>(
      ADD_ISSUE_MUTATION,
      { projectId: meta.projectId, contentId },
    );
    const itemId = added.addProjectV2ItemById?.item?.id;
    if (!itemId) throw new Error("GitHub did not add the issue to the board");
    return itemId;
  }

  async createDraftOnBoard(board: BoardTarget, input: NewDraftCard): Promise<CreatedCard> {
    const meta = await this.projectMeta(board);
    const created = await this.runGraphQl<{
      addProjectV2DraftIssue?: {
        projectItem?: { id?: string; content?: { id?: string } };
      };
    }>(CREATE_DRAFT_MUTATION, {
      projectId: meta.projectId,
      title: input.title,
      body: input.body,
      assigneeIds: input.assigneeIds ?? [],
    });
    const item = created.addProjectV2DraftIssue?.projectItem;
    const itemId = item?.id;
    if (!itemId) throw new Error("GitHub did not create the draft item");
    const contentId = item.content?.id ?? itemId;
    return { itemId, contentId };
  }

  async projectOptions(board: BoardTarget): Promise<string[]> {
    const meta = await this.projectMeta(board);
    const spec = meta.singleSelectFields.get("Project");
    if (!spec) throw new Error("Project has no Project field");
    return [...spec.options.keys()];
  }

  async setFieldValue(board: BoardTarget, item: BoardItem, field: "Project" | "Priority" | "Status", value: string): Promise<void> {
    const meta = await this.projectMeta(board);
    if (field === "Status") {
      await this.updateStatus(board, item, value as BoardItem["status"]);
      return;
    }
    const spec = meta.singleSelectFields.get(field);
    if (!spec) throw new Error(`Project has no ${field} field`);
    const optionId = spec.options.get(value);
    if (!optionId) throw new Error(`${field} has no option ${value} on this board`);
    await this.runGraphQl(FIELD_VALUE_MUTATION, {
      projectId: meta.projectId,
      itemId: item.itemId,
      fieldId: spec.fieldId,
      optionId,
    });
  }

  /** Resolve GitHub logins to user node IDs, failing on any unknown login. */
  private async userIds(userLogins: string[]): Promise<string[]> {
    const assigneeIds: string[] = [];
    for (const login of userLogins) {
      const data = await this.runGraphQl<{ user?: { id?: string } }>(USER_QUERY, { login });
      if (!data.user?.id) throw new Error(`GitHub user ${login} was not found`);
      assigneeIds.push(data.user.id);
    }
    return assigneeIds;
  }

  async assignIssue(contentId: string, userLogins: string[]): Promise<void> {
    if (!userLogins.length) return;
    const assigneeIds = await this.userIds(userLogins);
    await this.runGraphQl(
      `mutation($assignableId: ID!, $assigneeIds: [ID!]!) {
        addAssigneesToAssignable(input: { assignableId: $assignableId, assigneeIds: $assigneeIds }) {
          assignable {
            ... on Issue { id }
            ... on PullRequest { id }
          }
        }
      }`,
      { assignableId: contentId, assigneeIds },
    );
  }

  async updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    if (item.type !== "DRAFT_ISSUE" || !item.contentId) throw new Error("only a draft item can be assigned");
    const assigneeIds = await this.userIds(userLogins);
    await this.runGraphQl(
      `mutation($draftId: ID!, $assigneeIds: [ID!]) {
        updateProjectV2DraftIssue(input: { draftIssueId: $draftId, assigneeIds: $assigneeIds }) {
          draftIssue { id }
        }
      }`,
      { draftId: item.contentId, assigneeIds },
    );
  }

  async replaceAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    if (item.type === "DRAFT_ISSUE") {
      await this.updateDraftAssignees(item, userLogins);
      return;
    }
    if (!item.contentId) throw new Error("card has no assignable content id");
    const current = await this.userIds(item.assignees);
    if (current.length > 0) {
      await this.runGraphQl(
        `mutation($assignableId: ID!, $assigneeIds: [ID!]!) {
          removeAssigneesFromAssignable(input: { assignableId: $assignableId, assigneeIds: $assigneeIds }) {
            assignable {
              ... on Issue { id }
              ... on PullRequest { id }
            }
          }
        }`,
        { assignableId: item.contentId, assigneeIds: current },
      );
    }
    await this.assignIssue(item.contentId, userLogins);
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    if (!item.contentId) throw new Error("card has no commentable content id");
    await this.runGraphQl(COMMENT_MUTATION, {
      subjectId: item.contentId,
      body,
    });
  }

  async updateComment(commentId: string, body: string): Promise<void> {
    await this.runGraphQl(UPDATE_COMMENT_MUTATION, { id: commentId, body });
  }

  async closeIssue(item: BoardItem, reason: "completed" | "not planned"): Promise<void> {
    if (item.type !== "ISSUE" || !item.contentId) throw new Error("only an issue-backed card can be closed");
    const stateReason = reason === "completed" ? "COMPLETED" : "NOT_PLANNED";
    await this.runGraphQl(CLOSE_ISSUE_MUTATION, {
      issueId: item.contentId,
      stateReason,
    });
  }

  async updateDraftBody(item: BoardItem, body: string): Promise<void> {
    if (item.type !== "DRAFT_ISSUE" || !item.contentId) {
      throw new Error("only a draft item can have its body updated");
    }
    await this.runGraphQl(DRAFT_BODY_MUTATION, {
      draftId: item.contentId,
      body,
    });
  }

  async updateIssueBody(item: BoardItem, body: string): Promise<void> {
    if (item.type !== "ISSUE" || !item.contentId) {
      throw new Error("only an issue-backed card can have its body updated");
    }
    await this.runGraphQl(ISSUE_BODY_MUTATION, {
      issueId: item.contentId,
      body,
    });
  }

  async deleteBoardItem(board: BoardTarget, itemId: string): Promise<void> {
    const meta = await this.projectMeta(board);
    const deleted = await this.runGraphQl<{ deleteProjectV2Item?: { deletedItemId?: string } }>(
      DELETE_BOARD_ITEM_MUTATION,
      { projectId: meta.projectId, itemId },
    );
    if (!deleted.deleteProjectV2Item?.deletedItemId) {
      throw new Error("GitHub did not remove the board item");
    }
  }

  async deleteIssue(contentId: string): Promise<void> {
    const deleted = await this.runGraphQl<{ deleteIssue?: { repository?: { nameWithOwner?: string } } }>(
      DELETE_ISSUE_MUTATION,
      { issueId: contentId },
    );
    if (!deleted.deleteIssue?.repository?.nameWithOwner) {
      throw new Error("GitHub did not delete the issue");
    }
  }

  async getPullRequest(url: string): Promise<PullRequest> {
    const ref = parsePullRequestUrl(url);
    const data = await this.runGraphQl<{
      repository?: {
        pullRequest?: {
          url?: string;
          number?: number;
          state?: "OPEN" | "CLOSED" | "MERGED";
          merged?: boolean;
          baseRefName?: string;
          headRefName?: string;
        };
      };
    }>(
      `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            url
            number
            state
            merged
            baseRefName
            headRefName
          }
        }
      }`,
      {
        owner: ref.repository.split("/")[0],
        name: ref.repository.split("/")[1],
        number: ref.number,
      },
    );
    const pr = data.repository?.pullRequest;
    if (!pr?.url || !pr.number || !pr.state || !pr.baseRefName || !pr.headRefName) {
      throw new Error(`Pull request ${url} was not found or is not accessible`);
    }
    return {
      url: pr.url,
      repository: ref.repository,
      number: pr.number,
      state: pr.state === "OPEN" ? "OPEN" : "CLOSED",
      merged: Boolean(pr.merged),
      baseRefName: pr.baseRefName,
      headRefName: pr.headRefName,
    };
  }

  async createPullRequest(input: {
    repository: string;
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<string> {
    const [owner, name] = input.repository.split("/");
    if (!owner || !name) throw new Error("repository must look like owner/repo");
    const repoData = await this.runGraphQl<{ repository?: { id?: string } }>(REPOSITORY_QUERY, { owner, name });
    if (!repoData.repository?.id) throw new Error(`Repository ${input.repository} is not accessible`);
    const created = await this.runGraphQl<{
      createPullRequest?: { pullRequest?: { url?: string; number?: number } };
    }>(
      `mutation($repositoryId: ID!, $headRefName: String!, $baseRefName: String!, $title: String!, $body: String!) {
        createPullRequest(input: {
          repositoryId: $repositoryId,
          headRefName: $headRefName,
          baseRefName: $baseRefName,
          title: $title,
          body: $body
        }) {
          pullRequest { url number }
        }
      }`,
      {
        repositoryId: repoData.repository.id,
        headRefName: input.head,
        baseRefName: input.base,
        title: input.title,
        body: input.body,
      },
    );
    const url = created.createPullRequest?.pullRequest?.url;
    if (!url) throw new Error("GitHub did not create the pull request");
    return url;
  }

  async mergePullRequest(
    url: string,
    method: "merge" | "squash" | "rebase",
  ): Promise<PullRequest> {
    const ref = parsePullRequestUrl(url);
    const [owner, name] = ref.repository.split("/");
    await this.runGraphQl(
      `mutation($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!) {
        mergePullRequest(input: { pullRequestId: $pullRequestId, mergeMethod: $mergeMethod }) {
          pullRequest { id merged }
        }
      }`,
      { pullRequestId: await this.pullRequestId(owner!, name!, ref.number), mergeMethod: method.toUpperCase() },
    );
    const after = await this.getPullRequest(url);
    if (!after.merged) {
      throw new Error(`pull request ${url} did not merge`);
    }
    return after;
  }

  private async pullRequestId(owner: string, name: string, number: number): Promise<string> {
    const data = await this.runGraphQl<{
      repository?: { pullRequest?: { id?: string } };
    }>(
      `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
      }`,
      { owner, name, number },
    );
    const id = data.repository?.pullRequest?.id;
    if (!id) throw new Error(`Pull request #${number} was not found or is not accessible`);
    return id;
  }
}
