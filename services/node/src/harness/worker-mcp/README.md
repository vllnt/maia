# Worker MCP launch

Runs the Node's own CLI bundle on the Node's own runtime, by absolute path,
never a PATH lookup: `maia.mjs` beside the Node's bundle, which the Node's
build copies there from the CLI build of the same release. Every install
carries it (pnpm 11's per-package global trees included), and the Node never
depends on `@maiaos/cli` at run time. It follows links one
hop at a time and checks every directory on the way; a CLI file the coding
Session or another user could write or redirect, and a runtime the Session
could write, refuse the launch with an error that names the file and the fix.
Codex and Claude launch it as the reserved `maia_worker` server, in a neutral
cwd, with `mcp --worker` and the Session environment. The role table owns
tool exposure; this scope grants no authority and never serializes a
credential into configuration or argv.

Tests use temporary files, links and permissions and check credential
requirements, trusted file resolution, refusals, argv, and the bundled CLI
found in a per-package install fixture built from the Node's own manifest.
The release tooling installs the packed Node alone and runs its bundled CLI. Vendor launch
tests and the application Session request integration tests cover admission
and real SQLite/loopback authentication.
