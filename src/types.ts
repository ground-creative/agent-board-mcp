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
  org: string;
  projectNumber: number;
  projectName?: string;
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

export interface BoardGateway {
  viewer(): Promise<Viewer>;
  listProjectItems(): Promise<BoardItem[]>;
  getItem(ref: CardRef): Promise<BoardItem | undefined>;
  updateStatus(item: BoardItem, status: Status): Promise<void>;
  addComment(item: BoardItem, body: string): Promise<void>;
  updateDraftBody(item: BoardItem, body: string): Promise<void>;
  getPullRequest(url: string): Promise<PullRequest>;
}

export interface FocusMarker {
  repository: string;
  number: number;
  note: string;
  at: string;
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
