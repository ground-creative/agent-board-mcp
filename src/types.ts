export type Role = "developer" | "devops";

export type Status =
  | "Todo"
  | "In progress"
  | "Requires followup"
  | "Waiting"
  | "In review"
  | "Done"
  | "Production"
  | "Paused";

export interface BoardConfig {
  role: Role;
  org?: string;
  projectNumber?: number;
}

/** Identifies one GitHub Projects board. */
export interface BoardTarget {
  org: string;
  projectNumber: number;
}

/** A board target plus an optional Project-field filter. "all" means no filter. */
export interface BoardSelector {
  org?: string;
  projectNumber?: number;
  /** Project field value, or "all" for every project on the board. Never omitted. */
  project: string;
}

/** A board selector plus the role making the call. */
export interface CallContext extends BoardSelector {
  role: Role;
}

export interface CardRef {
  repository: string;
  number: number;
}

export interface Comment {
  /** Comment node id — needed to edit the comment. */
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface BoardItem {
  itemId: string;
  contentId: string;
  type: "ISSUE" | "DRAFT_ISSUE";
  repository?: string;
  number?: number;
  title: string;
  body: string;
  /** Login of the account that created the card (issue author, draft creator), or null. */
  author?: string | null;
  url?: string;
  state?: "OPEN" | "CLOSED";
  status: Status | null;
  project: string | null;
  priority?: string | null;
  assignees: string[];
  updatedAt: string;
  comments: Comment[];
}

export interface Viewer {
  login: string;
  id: string;
}

export interface PullRequest {
  url: string;
  repository: string;
  number: number;
  state: "OPEN" | "CLOSED";
  merged: boolean;
  baseRefName: string;
  headRefName: string;
}

export interface NewIssueCard {
  repository: string;
  title: string;
  body: string;
}

export interface NewDraftCard {
  title: string;
  body: string;
  /** User node IDs to assign at creation time. */
  assigneeIds?: string[];
}

export interface CreatedCard {
  itemId: string;
  contentId: string;
  number?: number;
  url?: string;
}

/** Just enough of a repository issue to tell "not on the board" from "not visible". */
export interface IssueSummary {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
}

/** Notification metadata only: no comment body or private repository fields. */
export interface BoardNotification {
  threadId: string;
  repository: string;
  title: string;
  subjectType: string;
  reason: string;
  url: string | null;
  updatedAt: string;
}

export interface BoardGateway {
  viewer(): Promise<Viewer>;
  /** Resolve a GitHub login to its account, or undefined when no such user is visible. */
  resolveUser(login: string): Promise<Viewer | undefined>;
  /** Logins that may be assigned issues in this repository. */
  assignableUsers(repository: string): Promise<string[]>;
  /** Option names of the board's Project field, in board order. */
  projectOptions(board: BoardTarget): Promise<string[]>;
  listProjectItems(board: BoardTarget): Promise<BoardItem[]>;
  getItem(board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined>;
  /** Read a repository issue by number. Absent and not-permitted both return undefined. */
  getIssue(repository: string, number: number): Promise<IssueSummary | undefined>;
  updateStatus(board: BoardTarget, item: BoardItem, status: Status): Promise<void>;
  closeIssue(item: BoardItem, reason: "completed" | "not planned"): Promise<void>;
  createIssue(input: NewIssueCard): Promise<{ contentId: string; number: number; url: string }>;
  addIssueToBoard(board: BoardTarget, contentId: string): Promise<string>;
  createDraftOnBoard(board: BoardTarget, input: NewDraftCard): Promise<CreatedCard>;
  setFieldValue(board: BoardTarget, item: BoardItem, field: "Project" | "Priority" | "Status", value: string): Promise<void>;
  assignIssue(contentId: string, userLogins: string[]): Promise<void>;
  updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void>;
  /** Replace the assignees of a card or draft with exactly these logins (old ones removed). */
  replaceAssignees(item: BoardItem, userLogins: string[]): Promise<void>;
  addComment(item: BoardItem, body: string): Promise<void>;
  /** Replace the body of a comment by its node id. */
  updateComment(commentId: string, body: string): Promise<void>;
  updateDraftBody(item: BoardItem, body: string): Promise<void>;
  /** Replace the body of an issue-backed card (not a draft). */
  updateIssueBody(item: BoardItem, body: string): Promise<void>;
  deleteBoardItem(board: BoardTarget, itemId: string): Promise<void>;
  deleteIssue(contentId: string): Promise<void>;
  getPullRequest(url: string): Promise<PullRequest>;
  /** Unread notifications for one repository; metadata only. */
  listNotifications(repository: string): Promise<BoardNotification[]>;
  /** Mark a single thread read only after the linked item has been read. */
  markNotificationRead(repository: string, threadId: string): Promise<void>;
  /** Subscribe the authenticated account to activity in one working repository. */
  watchRepository(repository: string): Promise<{ repository: string; subscribed: true }>;
  /** Open a pull request `head` → `base` in the repository. Returns its URL. */
  createPullRequest(input: {
    repository: string;
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<string>;
  /** Merge an open pull request. Returns the PR as read back after the merge. */
  mergePullRequest(
    url: string,
    method: "merge" | "squash" | "rebase",
  ): Promise<PullRequest>;
}

export function repositoryRef(repository: string, number: number): CardRef {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("repository must look like owner/repo");
  }
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error("card number must be a positive integer");
  }
  return { repository, number };
}

export function sameMembers(left: string[], right: string[]): boolean {
  return [...left].sort().join("\u0000") === [...right].sort().join("\u0000");
}

export function parsePullRequestUrl(url: string): { repository: string; number: number } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("pull request URL is invalid");
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error("pull request URL must be an https://github.com URL");
  }
  const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/)?$/);
  if (!match) {
    throw new Error("pull request URL must look like https://github.com/owner/repo/pull/123");
  }
  const owner = match[1]!;
  const name = match[2]!;
  const number = Number(match[3]!);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error("pull request number is invalid");
  }
  return { repository: `${owner}/${name}`, number };
}
