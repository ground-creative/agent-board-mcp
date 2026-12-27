# Agent Board MCP

A Model Context Protocol server that gives the Developer and DevOps agents their
board operations on GitHub Projects as named tools. One project, one role per
server process.

It does nothing on its own. It is the tool layer of two agents whose rules and
identities live in two other repositories:

| Repository                                                                           | What it is                                        | Why it matters here                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------- | --------------------------------------------------------------- |
| **this one** — [agent-board-mcp](https://github.com/ground-creative/agent-board-mcp) | the MCP server                                    | the only place the board statuses are enforced                  |
| [agent-roles](https://github.com/ground-creative/agent-roles)                        | the two agents — identity, tools, installed files | decides which server a role runs and with what environment      |
| [agent-skills](https://github.com/ground-creative/agent-skills)                      | the two skills the agents load                    | tells the agent what to do, in what order, and what never to do |

State of the chain today: the skills still tell the agents to call the GitHub API
with `gh api graphql`, and the role files do not reference this server yet. A
freshly installed agent works the board by hand; this server is ready but not
called.

> The MCP server is an interface boundary, not a credential boundary. It uses
> the authenticated `gh` CLI. Direct `gh` access must be blocked by a
> `preToolUse` hook or separated by credentials if hard prevention is needed.

## The two skills

One skill per role, in
[agent-skills](https://github.com/ground-creative/agent-skills). Each has a board
reference — the part this server replaces.

### `dev-rules` — the Developer's skill

- [skills/dev-rules/SKILL.md](https://github.com/ground-creative/agent-skills/blob/main/skills/dev-rules/SKILL.md)
- [skills/dev-rules/references/board.md](https://github.com/ground-creative/agent-skills/blob/main/skills/dev-rules/references/board.md)

Covers the coding standards and the git workflow: work on `dev`, never `main`,
never an unlinked repository issue as a second tracker. Its board reference names
the statuses the Developer may set, the rule that the Developer never sets `In
review`, `Done` or `Production`, and the triage and follow-up queries. Those
queries map onto `board_triage`, `board_get_card`, `developer_start_card`,
`developer_ask_question` and `developer_handoff_card`.

### `devops-rules` — the DevOps skill

- [skills/devops-rules/SKILL.md](https://github.com/ground-creative/agent-skills/blob/main/skills/devops-rules/SKILL.md)
- [skills/devops-rules/references/board.md](https://github.com/ground-creative/agent-skills/blob/main/skills/devops-rules/references/board.md)

Covers running what the projects run on: deploy and rollback order, the server
and proxy layers, review and merge, and the board. Its board reference owns the
scratchpad, the `In review` → `Done` → `Production` path and the review loop. It
maps onto `devops_read_scratchpad`, `devops_write_scratchpad`,
`devops_review_card`, `devops_return_card`, `devops_complete_card` and
`devops_verify_production`.

## The two roles

Two agents work the same board and do different jobs:

| Role          | Does                                     | On the board                                                                                               |
| ------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Developer** | Implements, tests and documents a change | Picks up a `Todo` card, works it at `In progress`, asks questions and hands it back at `Waiting`           |
| **DevOps**    | Reviews, merges, deploys and verifies    | Picks up a `Waiting` card, reviews it at `In review`, returns it or closes it out at `Done` / `Production` |

Each role runs its own copy of the server — `AGENT_BOARD_ROLE=developer` or
`AGENT_BOARD_ROLE=devops` — and is given only that role's tools. A tool for the
other role is refused, so a Developer session cannot set `Done` and a DevOps
session cannot start Developer work.

## The card lifecycle

A card is a GitHub issue on the project board. Its `Status` field says whose turn
it is:

| Status              | Whose turn                  | Set by                                             |
| ------------------- | --------------------------- | -------------------------------------------------- |
| `Todo`              | Developer                   | the card is created that way                       |
| `In progress`       | Developer                   | `developer_start_card`                             |
| `Requires followup` | Developer                   | `devops_return_card`                               |
| `Waiting`           | DevOps                      | `developer_ask_question`, `developer_handoff_card` |
| `In review`         | DevOps                      | `devops_review_card`                               |
| `Done`              | nobody — finished, not live | `devops_complete_card`                             |
| `Production`        | nobody — verified live      | `devops_verify_production`                         |
| `Paused`            | nobody                      | set outside the server                             |

The Developer never sets `In review`, `Done` or `Production`; DevOps owns those.
A handover reaches `Waiting` only with a report and an open, unmerged pull request
whose base is `dev`.

## What it does

- Works against one configured organisation, project number and `Project` value per
  server process.
- Identifies a card by repository plus issue number, not issue number alone.
- Keeps assignees and issue state unchanged on every write, and reads the card back
  afterwards.
- Reads back posted comments and scratchpad entries to confirm they were stored.
- Developer: acts only on open cards assigned to the authenticated account, allows
  one active card at a time, moves `Todo`/`Requires followup` to `In progress`, and
  requires an open `dev` pull request for handover.
- DevOps: operates only through the project scratchpad, assigned to the DevOps
  account and focused on the selected card.

## Tools

Every role gets:

| Tool             | Does                                                        |
| ---------------- | ----------------------------------------------------------- |
| `board_whoami`   | authenticated account and configured role                   |
| `board_triage`   | the cards it is this role's turn on, limited to the project |
| `board_get_card` | one card by repository and issue number                     |

Developer:

| Tool                     | Does                                                      |
| ------------------------ | --------------------------------------------------------- |
| `developer_start_card`   | `Todo` / `Requires followup` → `In progress`              |
| `developer_ask_question` | posts the question and sets `Waiting`                     |
| `developer_handoff_card` | posts the report, checks the pull request, sets `Waiting` |

DevOps:

| Tool                       | Does                                               |
| -------------------------- | -------------------------------------------------- |
| `devops_read_scratchpad`   | reads the scratchpad and its current focus         |
| `devops_write_scratchpad`  | appends an entry, optionally focusing a card       |
| `devops_review_card`       | `Waiting` → `In review`                            |
| `devops_return_card`       | `In review` → `Requires followup`, with the reason |
| `devops_complete_card`     | `In review` → `Done`, with the note                |
| `devops_verify_production` | `Done` → `Production`, with the live evidence      |

The `devops_write_scratchpad` tool writes a dated entry and, when given
`focus_repository` and `focus_number`, stores a marker in the scratchpad body.
The following DevOps transition refuses any card other than that focused card.

## Install

Installing this repository only registers the server in the host's MCP
configuration. On its own it changes no agent: the roles in
[agent-roles](https://github.com/ground-creative/agent-roles) do not reference
it and the skills in
[agent-skills](https://github.com/ground-creative/agent-skills) still tell the
agents to use `gh api graphql`. The server is ready for the role files and the
board references to be switched over to it.

Run once from this repository for each role. The installer builds the server if
needed and adds a role-specific entry to the VS Code user MCP configuration.

```bash
cd /home/irony/agents/mcp-servers/agent-board

npm run install:mcp -- --role developer \
  --org Jinda-Outsourcing-Co-Ltd \
  --project-number 1 \
  --project "Jinda Website"

npm run install:mcp -- --role devops \
  --org Jinda-Outsourcing-Co-Ltd \
  --project-number 1 \
  --project "Jinda Website"
```

This writes two entries, `agent-board-developer` and `agent-board-devops`, to
`~/.config/Code/User/mcp.json` by default. Use `--mcp-file <path>` to target a
workspace-specific `.vscode/mcp.json` instead. Re-running the command for a role
replaces that role's entry and leaves the other role and other MCP servers
alone.

Requirements: Node 22.12+, the `gh` CLI logged in with board access, and this
repository checked out locally. No GitHub token is stored in the MCP config; the
server invokes the existing `gh` login.

Verify installation with:

```bash
node -e 'const c=require(process.env.HOME+"/.config/Code/User/mcp.json"); console.log(Object.keys(c.servers).filter(k=>k.startsWith("agent-board-")))'
```

Expected: `[ 'agent-board-developer', 'agent-board-devops' ]`.

Then start a new VS Code chat, open **Customizations → MCP Servers**, and confirm
both `agent-board-developer` and `agent-board-devops` are listed. Start the
Developer role in one chat and the Devops role in another; each only sees its own
role's tools.

## Configuration

Run one server process per role. The installer writes these environment
variables for each role; they are required when starting the server manually.

| Variable                     | Required | Meaning                            |
| ---------------------------- | -------- | ---------------------------------- |
| `AGENT_BOARD_ROLE`           | yes      | `developer` or `devops`            |
| `AGENT_BOARD_ORG`            | yes      | GitHub organisation login          |
| `AGENT_BOARD_PROJECT_NUMBER` | yes      | Project number from the board URL  |
| `AGENT_BOARD_PROJECT`        | yes      | The project item's `Project` value |

Authentication comes from the existing `gh` login (`gh auth status`); the server
does not read or store a separate token.

The installed VS Code user configuration has this shape:

```json
{
  "servers": {
    "agent-board-developer": {
      "type": "stdio",
      "command": "node",
      "args": ["/home/irony/agents/mcp-servers/agent-board/build/index.js"],
      "env": {
        "AGENT_BOARD_ROLE": "developer",
        "AGENT_BOARD_ORG": "Jinda-Outsourcing-Co-Ltd",
        "AGENT_BOARD_PROJECT_NUMBER": "1",
        "AGENT_BOARD_PROJECT": "Jinda Website"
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

`npm install` without `--legacy-peer-deps` hit an npm Arborist peer-resolution
crash with the currently selected packages on this machine. The lockfile is
committed; the tests use in-memory gateways and never modify a live board.

## Role packaging

This repository is standalone and has no board of its own. Both roles run this
one server through the two installer entries above. Do not put credentials in the
package; the server relies on the host's `gh` authentication.
