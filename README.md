# Agent Board MCP

Role-scoped Model Context Protocol server for GitHub Projects boards. It gives
Developer and DevOps agents named board operations instead of raw status
mutations.

> The MCP server is an interface boundary, not a credential boundary. It uses
> the authenticated `gh` CLI. Direct `gh` access must be blocked by a
> `preToolUse` hook or separated by credentials if hard prevention is needed.

## What it does

- Works against one configured organisation, project number and `Project` value per
  server process.
- Identifies a card by repository plus issue number, not issue number alone.
- Developer operations act only on open cards assigned to the authenticated account.
- Allows one active Developer card at a time.
- Developer status moves only between `Todo`/`Requires followup`/`Waiting` and
  `In progress`; `In review` is not available to the Developer.
- Developer handover takes a non-empty report and an open, unmerged pull request
  whose base is `dev`, and leaves the card at `Waiting`.
- DevOps operations require the project scratchpad, assigned to the authenticated
  DevOps account and focused on the selected card.
- Status ownership: `In review`, `Done` and `Production` are DevOps-only.
- Keeps assignees and issue state unchanged on every write, and reads the card
  back afterwards.
- Reads back posted comments and scratchpad entries to confirm they were stored.

## Tools

Both roles get:

- `board_whoami`
- `board_triage`
- `board_get_card`

Developer only:

- `developer_start_card`
- `developer_ask_question`
- `developer_handoff_card`

DevOps only:

- `devops_read_scratchpad`
- `devops_write_scratchpad`
- `devops_review_card`
- `devops_return_card`
- `devops_complete_card`
- `devops_verify_production`

The `devops_write_scratchpad` tool writes a dated entry and, when given
`focus_repository` and `focus_number`, stores a marker in the scratchpad body.
The following DevOps transition refuses any card other than that focused card.

## Install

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

This repository is standalone and has no board of its own. The same server now
supports both roles through the two installer entries above: Developer gets only
Developer tools and DevOps gets only DevOps tools. Do not put credentials in the
package; the server relies on the host's `gh` authentication.
