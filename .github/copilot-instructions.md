# Agent board MCP

Use the official MCP TypeScript SDK v2 and its current documentation:

- https://github.com/modelcontextprotocol/typescript-sdk
- https://ts.sdk.modelcontextprotocol.io/v2/
- https://modelcontextprotocol.io/docs/develop/build-server

This is standalone infrastructure. It is not a client project and has no board
of its own. Keep role policy in the server; agent skills describe when to use
its tools. Never put a credential, token or real environment file in source,
configuration, test fixtures, logs or command output.

Run `npm run check` before committing. Tests use fake gateways and must never
write to a live board.
