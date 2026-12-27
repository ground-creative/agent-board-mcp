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
- **The project filter is required on every call.** `project` is either one
  `Project` field value or `"all"`. `"all"` covers every project on the board —
  use it when the operator asks to check everything.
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
- **Completion closes the issue.** `devops_complete_card` and
  `devops_verify_production` close the backing issue as completed as part of the
  transition: the server closes the issue first, then sets the status, so GitHub's
  built-in "item closed" workflow (which would set `Done`) cannot clobber a
  `Production` status. Re-verifying an already-closed card is allowed.
- **DevOps scratchpad.** DevOps transitions require the card's project to have a
  `[devops scratchpad] <project>` draft assigned to the DevOps account, that has
  been read with `devops_read_scratchpad` in this session, and whose `## Checklist`
  lists exactly the open cards of that project. An out-of-date checklist is
  refused until the body is rebuilt from the board and written with
  `devops_write_scratchpad`. The procedure is the skill's
  `references/scratchpad.md`; the server does not append entries or inject
  markers.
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

| Tool                 | Returns                                                                  |
| -------------------- | ------------------------------------------------------------------------ |
| `board_whoami`       | the authenticated GitHub account and the configured role                 |
| `board_triage`       | the cards it is this role's turn on, in the selected board and `project` |
| `board_get_card`     | one card, addressed by `repository` (`owner/repo`) and issue `number`    |
| `board_create_card`  | a new issue-backed card on the board, assigned to the caller             |
| `board_create_draft` | a new draft item with no repository (New Project / Miscellaneous)        |
| `board_set_priority` | sets `Priority` to High / Medium / Low, then reads it back               |

Every tool except `board_whoami` accepts the board selector:

| Argument         | Required         | Meaning                                                                     |
| ---------------- | ---------------- | --------------------------------------------------------------------------- |
| `org`            | unless defaulted | GitHub organisation login of the board                                      |
| `project_number` | unless defaulted | number of the GitHub Projects board                                         |
| `project`        | yes              | `Project` field value, e.g. `Jinda Website`, or `"all"` for the whole board |

Developer role:

| Tool                     | Does                                                                   |
| ------------------------ | ---------------------------------------------------------------------- |
| `developer_start_card`   | `Todo` / `Requires followup` → `In progress`                           |
| `developer_ask_question` | posts a signed question, sets `Waiting`                                |
| `developer_handoff_card` | posts the completion report, verifies the pull request, sets `Waiting` |

DevOps role:

| Tool                       | Does                                                                    |
| -------------------------- | ----------------------------------------------------------------------- |
| `devops_edit_draft`        | replaces a devops-owned draft's complete body, then reads it back       |
| `devops_read_scratchpad`   | reads the `[devops scratchpad] <project>` draft for the named `project` |
| `devops_write_scratchpad`  | replaces that scratchpad's complete body                                |
| `devops_review_card`       | `Waiting` → `In review`                                                 |
| `devops_return_card`       | `In review` → `Requires followup`, posts the reason                     |
| `devops_complete_card`     | `In review` → `Done`, posts the completion note                         |
| `devops_verify_production` | `Done` → `Production`, posts the live verification evidence             |

A server process runs exactly one role (`AGENT_BOARD_ROLE`) and registers only
that role's tools plus the shared ones.

## Status flow

| Status              | Meaning                                    | Set by                                             |
| ------------------- | ------------------------------------------ | -------------------------------------------------- |
| `Todo`              | ready for the Developer                    | created that way                                   |
| `In progress`       | Developer is working it                    | `developer_start_card`                             |
| `Waiting`           | DevOps's turn — a question or a handover   | `developer_ask_question`, `developer_handoff_card` |
| `In review`         | DevOps is reviewing                        | `devops_review_card`                               |
| `Requires followup` | returned to the Developer                  | `devops_return_card`                               |
| `Done`              | reviewed and merged, not yet verified live | `devops_complete_card`                             |
| `Production`        | verified live                              | `devops_verify_production`                         |
| `Paused`            | stopped                                    | outside this server                                |

## Install

Requires Node 22.12+ and the `gh` CLI already logged in with board access. No
token is stored in the MCP configuration.

From a checkout of this repository:

```bash
npm run install:mcp
```

The installer builds the server if needed and writes two role-bound entries into
`~/.config/Code/User/mcp.json`:

- `agent-board-developer` — `AGENT_BOARD_ROLE=developer`, lists only the shared
  and Developer tools
- `agent-board-devops` — `AGENT_BOARD_ROLE=devops`, lists only the shared and
  DevOps tools

The two names are distinct on purpose: the agent's `tools` list can then say
`agent-board-developer/*` or `agent-board-devops/*`, so a Developer chat sees
only its six tools and a DevOps chat only its nine. Use `--mcp-file <path>` to
write a workspace `.vscode/mcp.json` instead.

Optionally pass `--org <org>` and `--project-number <number>` to store default
board values in the entry; without them each call must supply its own board
(which is what the tools are designed for, since the board changes per
repository).

Each server is scoped by the agent's `tools` list in its agent file, which the
`agent-roles` packages set (`agent-board-developer/<tool>` for Developer,
`agent-board-devops/<tool>` for DevOps). Reload the host and start a new session.

## Configuration

| Variable                     | Required | Meaning                                            |
| ---------------------------- | -------- | -------------------------------------------------- |
| `AGENT_BOARD_ROLE`           | yes      | `developer` or `devops`                            |
| `AGENT_BOARD_ORG`            | no       | default `org` when a tool call omits it            |
| `AGENT_BOARD_PROJECT_NUMBER` | no       | default `project_number` when a tool call omits it |

The installer sets these per role. A manual stdio entry looks like:

```json
{
  "servers": {
    "agent-board-developer": {
      "type": "stdio",
      "command": "node",
      "args": ["<checkout>/build/index.js"],
      "env": {
        "AGENT_BOARD_ROLE": "developer"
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

Integration state: the two role packages name this server's tools in their agent
`tools` lists. The skills' board references still instruct agents to call
`gh api graphql` directly; switching the skills over to these tools is the
remaining work.
