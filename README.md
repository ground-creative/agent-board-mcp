# Agent Board MCP

Role-scoped Model Context Protocol server for GitHub Projects boards. It gives
Developer and DevOps agents named board operations instead of raw status
mutations.

> The MCP server is an interface boundary, not a credential boundary. It uses
> the authenticated `gh` CLI. Direct `gh` access must be blocked by a
> `preToolUse` hook or separated by credentials if hard prevention is needed.

## What it enforces

- One configured organisation, project number and `Project` value per process.
- Card identity by repository plus issue number, not issue number alone.
- Developer operations only on open cards assigned to the authenticated account.
- One active Developer card at a time.
- Developer status transitions only through `Todo`/`Requires followup`/`Waiting`
  to `In progress`, then `In review` is unavailable to the Developer.
- Developer handover requires a non-empty report and an open, unmerged pull
  request whose base is `dev`; the result is `Waiting`.
- DevOps operations require the exact project scratchpad assigned to the
  authenticated DevOps account and focused on the selected card.
- Status ownership: `In review`, `Done` and `Production` are DevOps-only.
- Assignee and issue-state preservation for every write, including read-back.
- Posted comments and scratchpad entries are read back and verified.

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

## Configuration

Run one server process per role. Environment variables:

| Variable | Required | Meaning |
| --- | --- | --- |
| `AGENT_BOARD_ROLE` | yes | `developer` or `devops` |
| `AGENT_BOARD_ORG` | yes | GitHub organisation login |
| `AGENT_BOARD_PROJECT_NUMBER` | yes | Project number from the board URL |
| `AGENT_BOARD_PROJECT` | yes | The project item's `Project` value |

Authentication comes from the existing `gh` login (`gh auth status`); the server
does not read or store a separate token.

Example VS Code MCP entry:

```json
{
  "servers": {
    "agent-board": {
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

This repository is standalone and has no board of its own. `agent-roles` can
declare the same MCP server for both role packages later, with:

- Developer role: `AGENT_BOARD_ROLE=developer`, exposing Developer tools only.
- DevOps role: `AGENT_BOARD_ROLE=devops`, exposing DevOps tools only.

Do not put credentials in the package. The server relies on the host's `gh`
authentication.
