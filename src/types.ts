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
  url?: string;
  state?: "OPEN" | "CLOSED";
  status: Status | null;
  project: string | null;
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
}

export interface CreatedCard {
  itemId: string;
  contentId: string;
  number?: number;
  url?: string;
}

export interface BoardGateway {
  viewer(): Promise<Viewer>;
  listProjectItems(board: BoardTarget): Promise<BoardItem[]>;
  getItem(board: BoardTarget, ref: CardRef): Promise<BoardItem | undefined>;
  updateStatus(board: BoardTarget, item: BoardItem, status: Status): Promise<void>;
  closeIssue(item: BoardItem, reason: "completed" | "not planned"): Promise<void>;
  createIssue(input: NewIssueCard): Promise<{ contentId: string; number: number; url: string }>;
  addIssueToBoard(board: BoardTarget, contentId: string): Promise<string>;
  createDraftOnBoard(board: BoardTarget, input: NewDraftCard): Promise<CreatedCard>;
  setFieldValue(board: BoardTarget, item: BoardItem, field: "Project" | "Priority" | "Status", value: string): Promise<void>;
  assignIssue(contentId: string, userLogins: string[]): Promise<void>;
  updateDraftAssignees(item: BoardItem, userLogins: string[]): Promise<void>;
  addComment(item: BoardItem, body: string): Promise<void>;
  updateDraftBody(item: BoardItem, body: string): Promise<void>;
  getPullRequest(url: string): Promise<PullRequest>;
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
