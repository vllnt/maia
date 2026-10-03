# Worker MCP launch

Resolves the installed `maia` command from the Node's absolute PATH, outside
the coding Session's writable directories. Codex and Claude launch it as the
reserved `maia_worker` server, in a neutral cwd, with `mcp --worker` and the
Session environment. The role table owns tool exposure; this scope grants no
authority and never serializes a credential into configuration or argv.

Tests use temporary files and check credential requirements, trusted command
resolution and argv. Vendor launch tests and the application Session request
integration tests cover admission and real SQLite/loopback authentication.
