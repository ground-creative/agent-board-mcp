import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  BoardGateway,
  BoardItem,
  BoardTarget,
  CardRef,
  Comment,
  CreatedCard,
  NewDraftCard,
  NewIssueCard,
  PullRequest,
  Viewer,
} from "./types.js";
import { parsePullRequestUrl } from "./types.js";

const execFileAsync = promisify(execFile);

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
              body
              url
              state
              updatedAt
              repository { nameWithOwner }
              assignees(first: 10) { nodes { login } }
              comments(last: 20) { nodes { author { login } body createdAt } }
            }
            ... on DraftIssue {
              id
              title
              body
              updatedAt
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

const CLOSE_ISSUE_MUTATION = `
mutation($issueId: ID!, $stateReason: IssueClosedStateReason) {
  closeIssue(input: { issueId: $issueId, stateReason: $stateReason }) {
    issue { id state stateReason }
  }
}`;

const DRAFT_BODY_MUTATION = `
mutation($draftId: ID!, $body: String!) {
  updateProjectV2DraftIssue(input: { draftIssueId: $draftId, body: $body }) {
    projectV2DraftIssue { id }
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
mutation($projectId: ID!, $title: String!, $body: String) {
  addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body }) {
    projectV2Item { id }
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

interface GraphQlError {
  message?: string;
}

interface GraphQlResponse<T> {
  data?: T;
  errors?: GraphQlError[];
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
    repository?: { nameWithOwner?: string };
    assignees?: { nodes: Array<{ login: string }> };
    comments?: {
      nodes: Array<{ author: { login: string } | null; body: string; createdAt: string }>;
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

  constructor(private readonly ghBin = "gh") {}

  private async runGraphQl<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const args = ["api", "graphql", "-f", `query=${query}`];
    for (const [key, value] of Object.entries(variables)) {
      if (typeof value === "number") {
        args.push("-F", `${key}=${value}`);
      } else {
        args.push("-f", `${key}=${String(value)}`);
      }
    }

    let stdout: string;
    try {
      const result = await execFileAsync(this.ghBin, args, {
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      stdout = result.stdout;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "gh api graphql failed";
      throw new Error(`GitHub API request failed: ${detail.split("\n")[0]}`);
    }

    let response: GraphQlResponse<T>;
    try {
      response = JSON.parse(stdout) as GraphQlResponse<T>;
    } catch {
      throw new Error("GitHub API returned malformed JSON");
    }

    if (response.errors?.length) {
      throw new Error(`GitHub API error: ${errorText(response.errors)}`);
    }
    if (!response.data) {
      throw new Error("GitHub API returned no data");
    }
    return response.data;
  }

  async viewer(): Promise<Viewer> {
    const data = await this.runGraphQl<{ viewer?: Viewer }>(VIEWER_QUERY, {});
    if (!data.viewer?.login || !data.viewer.id) {
      throw new Error("GitHub CLI did not return the authenticated viewer");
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
    const assignees = raw.content.assignees?.nodes.map((node) => node.login) ?? [];
    const comments: Comment[] =
      raw.content.comments?.nodes.map((node) => ({
        author: node.author?.login ?? "ghost",
        body: node.body,
        createdAt: node.createdAt,
      })) ?? [];

    const repository = raw.content.repository?.nameWithOwner;

    return {
      itemId: raw.id,
      contentId: raw.content.id ?? "",
      type: raw.type,
      ...(repository !== undefined ? { repository } : {}),
      ...(raw.content.number !== undefined ? { number: raw.content.number } : {}),
      title: raw.content.title ?? "",
      body: raw.content.body ?? "",
      ...(raw.content.url !== undefined ? { url: raw.content.url } : {}),
      ...(raw.content.state !== undefined ? { state: raw.content.state } : {}),
      status: (statusNode?.name as BoardItem["status"]) ?? null,
      project: projectNode?.name ?? null,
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
    return matches[0];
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
    const created = await this.runGraphQl<{ addProjectV2DraftIssue?: { projectV2Item?: { id?: string } } }>(
      CREATE_DRAFT_MUTATION,
      { projectId: meta.projectId, title: input.title, body: input.body },
    );
    const itemId = created.addProjectV2DraftIssue?.projectV2Item?.id;
    if (!itemId) throw new Error("GitHub did not create the draft item");
    return { itemId, contentId: itemId };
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

  async assignIssue(contentId: string, userLogins: string[]): Promise<void> {
    if (!userLogins.length) return;
    const assigneeIds: string[] = [];
    for (const login of userLogins) {
      const data = await this.runGraphQl<{ user?: { id?: string } }>(USER_QUERY, { login });
      if (!data.user?.id) throw new Error(`GitHub user ${login} was not found`);
      assigneeIds.push(data.user.id);
    }
    await this.runGraphQl(
      `mutation($assignableId: ID!, $assigneeIds: [ID!]!) {
        addAssigneesToAssignable(input: { assignableId: $assignableId, assigneeIds: $assigneeIds }) {
          assignable { id }
        }
      }`,
      { assignableId: contentId, assigneeIds },
    );
  }

  async updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void> {
    if (item.type !== "DRAFT_ISSUE" || !item.contentId) throw new Error("only a draft item can be assigned");
    await this.assignIssue(item.contentId, userLogins);
  }

  async addComment(item: BoardItem, body: string): Promise<void> {
    if (!item.contentId) throw new Error("card has no commentable content id");
    await this.runGraphQl(COMMENT_MUTATION, {
      subjectId: item.contentId,
      body,
    });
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
}
