# Agent Board MCP

A Model Context Protocol server that exposes operations on a GitHub Projects
board as named tools. It exists so that two agents working the same board do not
each write their own GraphQL mutations: a **Developer** agent that implements
changes, and a **DevOps** agent that reviews and ships them. Beyond the role
check on every tool, it validates each operation's preconditions (card belongs to
the project, assignee, one active Developer card, open PR targeting `dev`,
scratchpad focus), posts the required comment or report, and reads every write
back to verify it landed.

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

> The server is an interface boundary, not a credential boundary. It uses the
> authenticated `gh` CLI. Hard prevention of direct `gh` board writes requires a
> `preToolUse` hook or separate credentials.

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

## Rules the server enforces

Status ownership:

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

The Developer tools cannot set `In review`, `Done` or `Production`.

Other checks, applied before every write:

- The card must belong to the configured project, and is identified by
  repository plus issue number — never issue number alone.
- Developer operations require an open issue assigned to the authenticated
  account, and only one Developer card may be `In progress` at a time.
- A handover requires a non-empty report and an open, unmerged pull request in
  the card's repository whose base branch is `dev` — a PR targeting `main` is
  rejected here. Keeping `main` protected from direct pushes is a repository
  branch rule (and the skills' rule "never work on `main`"), not something a
  board server can see.
- DevOps transitions require the project scratchpad, assigned to the DevOps
  account, whose focus marker names the card being acted on.
- Assignees and issue state are left unchanged; every write is read back and
  verified, including that an expected comment was actually stored.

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
