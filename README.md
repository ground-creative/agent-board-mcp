# Agent Board MCP

An MCP server for a GitHub Projects board. It replaces the hand-written
`gh api graphql` calls in the Developer and DevOps agents' skills with named
tools, so the board rules are enforced by the server instead of only by
instructions.

Two roles use it: **Developer** (implements changes) and **DevOps** (reviews and
ships). Each role runs its own server process with `AGENT_BOARD_ROLE` set.

## Features

- **One role per server process.** A Developer server exposes only the shared
  tools and the Developer tools; a DevOps server exposes only the shared tools
  and the DevOps tools. A tool belonging to the other role is not registered, and
  calling one through a mismatched service returns an error.
- **The board is a per-call argument.** Each tool takes `org` and
  `project_number` — the board named in the working repository's `AGENTS.md` — so
  one server process serves every repository and every board. `AGENT_BOARD_ORG`
  and `AGENT_BOARD_PROJECT_NUMBER` are optional defaults for when the call omits
  them.
- **The project is required and never inferred.** `project` is one `Project`
  field value, e.g. `Jinda Website`. There is no `"all"`: a value that is not a
  Project option on the board is refused by name, listing the valid ones.
  `board_projects` lists the options.
- **Cards are addressed by `owner/repo` plus issue number**, not by issue number
  alone, so two repositories cannot collide.
- **Status moves are role-checked, not status-limited.** Only DevOps tools can
  set `In review`, `Done` or `Production`; the Developer tools cannot. A DevOps
  status move accepts any source status except `Paused` (the operator's status).
  `In progress` is the developer's status: devops may set it only on a card
  assigned to the devops account.
- **Assignee is required at creation.** `board_create_card` and
  `board_create_draft` take `assignee`: `"self"` for the authenticated account or
  a GitHub login. A developer may assign only to itself; a devops login must be
  an assignable user of the repository. A new issue card lands at `Todo` when
  devops creates it and at `Waiting` when the developer creates it; a devops-created
  draft starts at `Requires followup`, a developer-created draft at `Waiting`.
  `devops_todo_card` moves an existing card to `Todo`.
- **Developer preconditions.** The card must be an open issue assigned to the
  authenticated account, and only one Developer card may be `In progress` at a
  time. The developer sees only its own cards, never a devops record, in triage,
  `board_list` and `board_projects`.
- **Handover proof.** `developer_handoff_card` requires a non-empty report. Pass
  `pr_url` when the change went through a pull request and it is checked: open,
  unmerged, in the card's repository, base `dev` (a PR targeting `main` is
  rejected). Omit `pr_url` for ordinary documented work pushed straight to `dev`.
- **Pull requests.** `developer_open_pull_request` opens one (topic branch →
  `dev`, signed, naming the card). `devops_merge_pull_request` merges an open,
  unmerged PR and refuses a `main` base — `main` is a release and is promoted by
  the operator.
- **Completion closes the issue.** `devops_complete_card` and
  `devops_verify_production` close the backing issue as completed as part of the
  transition: the server closes the issue first, then sets the status, so GitHub's
  built-in "item closed" workflow (which would set `Done`) cannot clobber a
  `Production` status.
- **DevOps scratchpad.** The pad holds card entries only: one `### Card #N`
  section per card with its `- [ ]` items, `---` between cards, the signature
  last — no heading above the cards, no prose. Every pad write rebuilds it from
  its card blocks, so stray prose is dropped. Ticking is unrestricted. Each card
  section ends with a **server-owned auto-close line**
  (`Card #N closes automatically when the card is Done or Production`), ticked by
  the server when the card reaches `Done` or `Production`; a caller-written copy
  is replaced. The **gate** covers every devops status write except `Paused`:
  the project must have a pad, read with `devops_read_scratchpad` in this
  session, and unchanged since that read. When the card is not listed, a working
  status (`Todo`, `In progress`, `In review`, `Requires followup`) gets its entry
  auto-added with one item; `Done`/`Production` are refused. `Done`/`Production`
  also require every one of the card's own items to be ticked — the auto-close
  line is ignored in that count. The pad's own status is derived, never passed:
  `Done` when every listed card's auto-close line is ticked, else `In progress`
  (a `Paused` pad keeps its status). Pads belong to a working set: the
  **current** pad is the active one (`In progress` or `Todo`), else the most
  recently updated; `devops_scratchpad_set_card` opens a new pad (dated title
  when the plain title is taken) when no active pad exists. `devops_write_scratchpad`
  is deleted; the pad is edited only through `devops_scratchpad_set_card`
  (whole item list for one card) and `devops_scratchpad_delete_card`.
- **Signed text.** Everything the server posts — card comments, created card and
  draft bodies, scratchpad and draft body edits — ends with
  `— <role> (AI agent) · <authenticated login>`. The server adds it itself; a
  caller-supplied text that already ends with a signature is not signed twice.
- **Read-back verification.** Writes re-fetch the affected item and check the
  expected status, assignment, issue state or stored text as applicable. A
  multi-step write is not an atomic transaction; an error may require a read
  before retrying.
- **Authentication is a GitHub token.** The server talks to
  `https://api.github.com/graphql` with `Authorization: Bearer $GITHUB_TOKEN`; the
  Developer role's private launcher supplies it from a local user-only credential
  file. No `gh` CLI is involved.

> The server is an interface boundary, not a credential boundary. It uses the
> token you give it. Hard prevention of direct board writes elsewhere requires a
> `preToolUse` hook or separate credentials. It works on the board and on the
> card's pull request (`developer_open_pull_request`, `devops_merge_pull_request`);
> it never commits, pushes or touches branches. Git-side rules (never `main`)
> belong to the skills and to repository branch protection.

The agents and their instructions are maintained in other repositories:

- [agent-roles](https://github.com/ground-creative/agent-roles) — the role
  packages and their installer. Roles:
  [Developer](https://github.com/ground-creative/agent-roles/blob/main/roles/developer/README.md),
  [DevOps](https://github.com/ground-creative/agent-roles/blob/main/roles/devops/README.md).
- [agent-skills](https://github.com/ground-creative/agent-skills) — the skills
  those roles load. The board-related ones are
  [`dev-rules`](https://github.com/ground-creative/agent-skills/tree/main/skills/dev-rules)
  (Developer) and
  [`devops-rules`](https://github.com/ground-creative/agent-skills/tree/main/skills/devops-rules)
  (DevOps); each has a `references/board.md` describing the board procedures
  these tools implement.

## Tools

Shared by both roles:

| Tool                       | Returns                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `board_whoami`             | the authenticated GitHub account and the configured role                                           |
| `board_triage`             | the cards it is this role's turn on, in the selected `project`                                     |
| `board_projects`           | every `Project` value with counts, open items and the devops summary                               |
| `board_list`               | one project's items as rows (`status` filter: `open` default, `finished`, `all`)                   |
| `board_get_card`           | one card with its complete paginated comment conversation; Developer only when assigned            |
| `board_create_card`        | a new issue-backed card (`assignee` required; starts at `Todo`/`Waiting`)                          |
| `board_create_draft`       | a new draft item with no repository (`assignee` required; starts at `Requires followup`/`Waiting`) |
| `board_draft_read`         | reads a draft as dated, authored sections (`messages: {date, author, body}`)                       |
| `board_draft_reply`        | appends a dated section; developer reply → `Waiting`, devops reply → `Requires followup`           |
| `board_draft_edit_section` | replaces one of your own draft sections (author check)                                             |
| `board_set_priority`       | sets `Priority` to High / Medium / Low, then reads it back                                         |
| `board_comment`            | posts a signed comment; nothing else changes                                                       |
| `board_edit_comment`       | replaces the text of a comment — the author only, signed, read back                                |
| `board_edit_card_body`     | replaces a card body — the creator only, signed, read back                                         |
| `board_delete_item`        | removes a card or draft — devops any, developer only its own                                       |

Developer notification tools (Developer process only):

| Tool                           | Does                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `board_notifications`          | lists unread metadata for one working repository after triage                       |
| `board_mark_notification_read` | marks one thread read after its linked card/draft was read; verifies its repository |
| `board_watch_repository`       | subscribes the authenticated Developer to the working repository and reads back     |

These are on-demand operations, not a heartbeat or automatic agent wake-up.

Every tool except `board_whoami` and `board_projects` accepts the board selector:

| Argument         | Required         | Meaning                                                                                                          |
| ---------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `org`            | unless defaulted | GitHub organisation login of the board                                                                           |
| `project_number` | unless defaulted | number of the GitHub Projects board                                                                              |
| `project`        | yes              | one `Project` field value, e.g. `Jinda Website` — never `"all"`; an unknown value is refused with the valid ones |

`board_projects` takes only `org` / `project_number` and is the way to discover
the Project values. Each row carries `open`, `finished`, `byStatus` (non-zero
only), `lastUpdated`, `summary` and `items` (open items: `number` or `"-"` for a
draft, `status`, `assignees`, `title`). Devops records (scratchpad, environment,
summary, routine, host) are excluded. The developer sees only its own cards,
with `summary: ""`.

Developer role:

| Tool                          | Does                                                                   |
| ----------------------------- | ---------------------------------------------------------------------- |
| `developer_start_card`        | `Todo` / `Requires followup` → `In progress`                           |
| `developer_set_status`        | moves your own card among `Todo`, `In progress`, `Waiting`; no comment |
| `developer_ask_question`      | posts a signed question, sets `Waiting`                                |
| `developer_open_pull_request` | opens a PR topic branch → `dev`, signed, naming the card               |
| `developer_handoff_card`      | posts the completion report, sets `Waiting`; `pr_url` optional         |

DevOps role:

| Tool                            | Does                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| `devops_summary_set`            | writes or deletes the project's `[devops summary] <project>` record        |
| `devops_read_scratchpad`        | reads the project's active `[devops scratchpad]` draft                     |
| `devops_scratchpad_set_card`    | adds or replaces one card entry in the current pad; creates it if absent   |
| `devops_scratchpad_delete_card` | removes one card entry from the current pad                                |
| `devops_env_read`               | reads the `[devops environment] <project>` record (`null` when absent)     |
| `devops_env_set`                | adds or replaces one environment entry (creates the record if absent)      |
| `devops_env_delete`             | removes one environment entry (removing the last deletes the record)       |
| `devops_env_delete_record`      | removes the whole environment record                                       |
| `devops_todo_card`              | sets `Todo` (gated)                                                        |
| `devops_start_card`             | sets `In progress` — only on a card assigned to devops (gated)             |
| `devops_review_card`            | sets `In review` (gated)                                                   |
| `devops_return_card`            | sets `Requires followup` (gated); posts the optional `reason`              |
| `devops_complete_card`          | closes the issue, sets `Done` (gated); posts the optional `note`           |
| `devops_verify_production`      | closes the issue, sets `Production` (gated); posts the optional `evidence` |
| `devops_reassign_card`          | replaces a card's or draft's single assignee; devops only                  |
| `devops_merge_pull_request`     | merges an open, unmerged PR; refuses a `main` base                         |

A server process runs exactly one role (`AGENT_BOARD_ROLE`) and registers only
that role's tools plus the shared ones — 23 tools for the Developer, 31 for
DevOps.

### Deleting a card or draft

`board_delete_item` removes a card or draft. Devops may remove any card or draft
in the project; a developer may remove only a card or draft assigned to itself.
Managed devops records (scratchpad, environment, summary, routine, host) are
refused — they have their own tools. An issue-backed card also has its backing
issue deletion is attempted; `deletedIssue` reports whether it succeeded. A draft
is removed from the board only. A deleted card's
`### Card #N` entry is dropped from the current pad, and when that was the pad's
only entry the pad draft is deleted too.

### Failed card creation

`board_create_card` and `board_create_draft` resolve `assignee` before anything
is created, and compensate for a failure part way through: the board item is
removed and a created issue is deleted on a best-effort basis. The original error
is retained when cleanup fails; do not assume no partial item survived.

## Status flow

| Status              | Meaning                                  | Set by                                                                 |
| ------------------- | ---------------------------------------- | ---------------------------------------------------------------------- |
| `Todo`              | ready for the Developer                  | devops sets it (a devops-created card starts here); `devops_todo_card` |
| `In progress`       | being worked                             | `developer_start_card`; `devops_start_card` on a devops card           |
| `Waiting`           | DevOps's turn — a question or a handover | `developer_ask_question`, `developer_handoff_card`                     |
| `In review`         | DevOps is reviewing                      | `devops_review_card`                                                   |
| `Requires followup` | returned to the Developer                | `devops_return_card`                                                   |
| `Done`              | finished, not live                       | `devops_complete_card`                                                 |
| `Production`        | verified live                            | `devops_verify_production`                                             |
| `Paused`            | stopped                                  | outside this server — devops tools refuse a Paused card                |

## Install

Use the role installer for a complete role + private skill + MCP installation
(`developer` or `devops`). It resolves the configured source to an immutable
commit, builds a managed private runtime and records version/integrity metadata:

```bash
python3 install.py --role developer --harness copilot
python3 install.py --role developer --harness claude
python3 install.py --role devops --harness copilot
python3 install.py --role devops --harness claude
```

Run one per role and harness used. Node 22.12+ and npm are required. Copilot
registration is written to both native `${COPILOT_HOME:-~/.copilot}/mcp-config.json`
(`mcpServers`) and VS Code's `${XDG_CONFIG_HOME:-~/.config}/Code/User/mcp.json`
(`servers`), preserving unrelated entries. Claude registration uses
`claude mcp add-json --scope user`, which writes Claude's default
`$HOME/.claude.json`; the installer does not set `CLAUDE_CONFIG_DIR`, so a normal
`claude` session sees the server. Each role installs only its own server entry
(`agent-board-developer` or `agent-board-devops`); the other role's entry and
unrelated servers are preserved.

Older builds set `CLAUDE_CONFIG_DIR=$HOME/.claude`, which wrote a stale
`~/.claude/.claude.json` entry that `claude` never reads. If a machine has that
file and `claude mcp list` is empty, remove the stale `agent-board-<role>` entry
from `~/.claude/.claude.json` (or delete that file when it holds nothing else)
and re-run the Claude install.

If `claude mcp list` is empty after an install, run the Claude harness install
again: a missing registration is repaired instead of failing the strict check.

The token is a limited-expiry classic PAT with `repo`, `project`, and `read:org`,
plus the required account/repository/organization access. Component installation
never prompts for it: it creates the protected launcher and reports credential
setup as pending. The Operator runs the installed helper's `--credentials`
command in their own terminal, which stores the token in a private user-only
credential file. A protected launcher supplies it to the server; no token or
token environment reference is stored in MCP configuration. Never put a token in
chat, a command argument or source. Git SSH authentication remains separate.

The role installer exposes the server through `agent-board-<role>/*` for
Copilot and `mcp__agent-board-<role>__*` for Claude, with `AGENT_BOARD_ROLE` set
to that role; the process registers only the shared tools plus that role's tools.
Reload/start a new session and verify `board_whoami` plus a read-only board
operation.

## Configuration

| Variable                     | Required | Meaning                                            |
| ---------------------------- | -------- | -------------------------------------------------- |
| `AGENT_BOARD_ROLE`           | yes      | `developer` or `devops`                            |
| `GITHUB_TOKEN`               | yes      | GitHub token, scopes `repo`, `project`, `read:org` |
| `AGENT_BOARD_ORG`            | no       | default `org` when a tool call omits it            |
| `AGENT_BOARD_PROJECT_NUMBER` | no       | default `project_number` when a tool call omits it |

A native Copilot entry has this shape (the role installer writes and verifies it).
The key and launcher are `agent-board-<role>` and `<role>-mcp` for the installed
role:

```json
{
  "mcpServers": {
    "agent-board-developer": {
      "type": "stdio",
      "command": "<private-agent-ops-bin>/developer-mcp",
      "args": ["<node executable>", "<managed-private-install>/build/index.js"],
      "env": { "AGENT_BOARD_ROLE": "developer" }
    },
    "agent-board-devops": {
      "type": "stdio",
      "command": "<private-agent-ops-bin>/devops-mcp",
      "args": ["<node executable>", "<managed-private-install>/build/index.js"],
      "env": { "AGENT_BOARD_ROLE": "devops" }
    }
  }
}
```

The token is never stored in this file. The launcher reads the protected local
credential without printing it. Optional board defaults are usually omitted: the
selected product repository supplies them per call.

## Development

```bash
npm install --legacy-peer-deps
npm run check
npm run build
```

`--legacy-peer-deps` works around an npm Arborist peer-resolution crash with the
selected packages. The lockfile is committed. Tests use in-memory gateways and an
in-memory MCP transport; they never touch a live board.

Integration state: the Developer and DevOps roles each declare this server for
Copilot and Claude, and their skills (`dev-rules`, `devops-rules`) use these MCP
tools for board, notification, record and PR work. Git commands remain local Git
operations over SSH; GitHub CLI is not a board fallback.
