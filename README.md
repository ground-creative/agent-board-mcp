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
- **Scoped to one board and one project.** `AGENT_BOARD_ORG`,
  `AGENT_BOARD_PROJECT_NUMBER` and `AGENT_BOARD_PROJECT` fix the board and the
  `Project` field value. Cards from another project are refused.
- **Cards are addressed by `owner/repo` plus issue number**, not by issue number
  alone, so two repositories cannot collide.
- **Status moves are role-checked.** Only DevOps tools can set `In review`,
  `Done` or `Production`; the Developer tools cannot. Each tool also checks the
  card's current status before moving it (for example `devops_review_card`
  accepts only `Waiting`).
- **Developer preconditions.** The card must be an open issue assigned to the
  authenticated account, and only one Developer card may be `In progress` at a
  time.
- **Handover proof.** `developer_handoff_card` requires a non-empty report and an
  open, unmerged pull request in the card's repository with base branch `dev`. A
  PR targeting `main` is rejected.
- **DevOps scratchpad.** DevOps transitions require the project's
  `[devops scratchpad] <project>` draft, assigned to the DevOps account, with its
  focus marker set to the card being acted on. `devops_write_scratchpad` appends
  a dated entry and sets that focus. **Known gap:** the marker and this tool's
  append model do not match the skills' scratchpad procedure, which rebuilds the
  whole draft body from the board on every update and never uses a focus marker.
  Card transitions therefore fail until `devops_write_scratchpad` has been called
  with that card; this needs reconciling before the skills switch over.
- **Signed audit comments.** Every status move also posts a comment on the
  card's issue (question, report, return reason, completion note or live
  evidence), signed with the role and the GitHub login.
- **Read-back verification.** After every write the server re-fetches the card
  and fails the call if the status, assignees or issue state changed
  unexpectedly, or if the expected comment is not present.
- **Authentication is the host's `gh` login.** No token is stored in the MCP
  configuration.

> The server is an interface boundary, not a credential boundary. It uses the
> authenticated `gh` CLI. Hard prevention of direct `gh` board writes requires a
> `preToolUse` hook or separate credentials. It operates on the board only; it
> never pushes, branches or merges. Git-side rules (never `main`) belong to the
> skills and to repository branch protection.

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

| Tool | Returns |
| --- | --- |
| `board_whoami` | the authenticated GitHub account and the configured role |
| `board_triage` | the cards it is this role's turn on, within the configured project |
| `board_get_card` | one card, addressed by `repository` (`owner/repo`) and issue `number` |

Developer role:

| Tool | Does |
| --- | --- |
| `developer_start_card` | `Todo` / `Requires followup` → `In progress` |
| `developer_ask_question` | posts a signed question, sets `Waiting` |
| `developer_handoff_card` | posts the completion report, verifies the pull request, sets `Waiting` |

DevOps role:

| Tool | Does |
| --- | --- |
| `devops_read_scratchpad` | reads the project's DevOps scratchpad and its current focus |
| `devops_write_scratchpad` | appends a dated entry; `focus_repository` + `focus_number` select the card the next transition will act on |
| `devops_review_card` | `Waiting` → `In review` |
| `devops_return_card` | `In review` → `Requires followup`, posts the reason |
| `devops_complete_card` | `In review` → `Done`, posts the completion note |
| `devops_verify_production` | `Done` → `Production`, posts the live verification evidence |

A server process runs exactly one role (`AGENT_BOARD_ROLE`) and registers only
that role's tools plus the shared ones.

## Status flow

| Status | Meaning | Set by |
| --- | --- | --- |
| `Todo` | ready for the Developer | created that way |
| `In progress` | Developer is working it | `developer_start_card` |
| `Waiting` | DevOps's turn — a question or a handover | `developer_ask_question`, `developer_handoff_card` |
| `In review` | DevOps is reviewing | `devops_review_card` |
| `Requires followup` | returned to the Developer | `devops_return_card` |
| `Done` | reviewed and merged, not yet verified live | `devops_complete_card` |
| `Production` | verified live | `devops_verify_production` |
| `Paused` | stopped | outside this server |

## Install

Requires Node 22.12+ and the `gh` CLI already logged in with board access. No
token is stored in the MCP configuration.

From a checkout of this repository, run once per role:

```bash
npm run install:mcp -- --role developer \
  --org <org> --project-number <number> --project "<Project value>"

npm run install:mcp -- --role devops \
  --org <org> --project-number <number> --project "<Project value>"
```

The installer builds the server if needed and writes `agent-board-developer` and
`agent-board-devops` entries into `~/.config/Code/User/mcp.json`. Use
`--mcp-file <path>` to write a workspace `.vscode/mcp.json` instead. Re-running
for one role replaces only that role's entry.

Reload the host and start a new session; each role then sees only its own tools.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `AGENT_BOARD_ROLE` | yes | `developer` or `devops` |
| `AGENT_BOARD_ORG` | yes | GitHub organisation login |
| `AGENT_BOARD_PROJECT_NUMBER` | yes | project number from the board URL |
| `AGENT_BOARD_PROJECT` | yes | the card's `Project` field value, used to scope every operation |

The installer sets these per role. A manual stdio entry looks like:

```json
{
  "servers": {
    "agent-board-developer": {
      "type": "stdio",
      "command": "node",
      "args": ["<checkout>/build/index.js"],
      "env": {
        "AGENT_BOARD_ROLE": "developer",
        "AGENT_BOARD_ORG": "<org>",
        "AGENT_BOARD_PROJECT_NUMBER": "<number>",
        "AGENT_BOARD_PROJECT": "<Project value>"
      }
    }
  }
}
```

## Development

```bash
npm install --legacy-peer-deps
npm run check
npm run build
```

`--legacy-peer-deps` works around an npm Arborist peer-resolution crash with the
selected packages. The lockfile is committed. Tests use in-memory gateways and an
in-memory MCP transport; they never touch a live board.

Current integration state: the two skills' board references still instruct agents
to call `gh api graphql` directly, and the role packages do not reference this
server yet. Pointing the skills at these tools and declaring the server in the
role packages is the remaining work.
