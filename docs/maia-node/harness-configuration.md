# Harness configuration

Status: planned (S13 configurator, S18 role scopes); nothing here is
implemented. Harness facts below must be re-checked against
each harness version when its adapter is built. Decisions:
[Maia configures every harness](../decisions.md#d-039),
[`skills` CLI as installer](../decisions.md#d-040).

## Goal

The user configures skills, instructions, MCP servers, subagents, hooks and
permissions once in Maia. Maia keeps every harness it manages (Claude Code,
Codex, Pi, Cursor, later others) equivalent at user and project level, on every
Node, so an agent behaves the same whichever harness or machine runs it.

Maia supplies operations, not decisions
([decision](../decisions.md#d-026)). Keeping environments in
sync is a Skill or a scheduled routine that calls the operations below; the
Node only applies explicit rules and never overwrites what a person wrote by
hand.

## Sources, layers and scopes

- **Sources.** `~/.maia` (user) and `<project>/.maia` (project, versioned)
  hold the intent. Per-OS and per-Node overrides live in the same files.
  Runtime state, including the ownership manifest, lives in the Maia home's
  runtime state, never in `.maia`.
- **Layers.** Built-in < user < project < Session or turn. Each item is
  versioned and pinned by digest.
- **Role scopes** (S18). _Shared_ items reach the user's harnesses and every
  worker. _Orchestrator-only_ items (the `maia-orchestration` Skill) reach only
  the user's plugin. _Worker-only_ items (the `maia-worker` Skill) are injected
  at launch into worker Sessions and are never written to shared directories.
- **Secrets** are never copied between harnesses or Nodes. Configuration refers
  to environment variables; each Node signs in to its own accounts.

## Operations

All are registry operations with SDK, Node, CLI and MCP bindings.

| Operation        | Kind     | Purpose                                                                                                                      |
| ---------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `config.resolve` | read     | The effective configuration for a harness, scope, Project and Node                                                           |
| `config.plan`    | read     | The exact changes `apply` would make, per harness and file, with the reason for each and anything that cannot be represented |
| `config.apply`   | mutation | Preview, confirmation, compare-and-set, receipt; backs up before any overwrite                                               |
| `config.drift`   | read     | Managed items whose content changed since Maia wrote them, and Nodes whose applied digest differs from the desired one       |
| `config.import`  | mutation | Adoption: proposes copying existing harness configuration into `.maia`; never moves files                                    |

## How an item reaches a harness

For each item, use the first route that works:

1. **Runtime injection** when Maia launches the harness: no file is written.
   This is the only route for worker-only items.
2. **Maia-owned whole files** in directories the harness merges (skills and
   agents directories, `~/.claude/rules/maia.md`, `.cursor/rules/maia-*.mdc`,
   Pi settings path arrays).
3. **Keyed entries** in shared structured files, through the harness's own CLI
   (`claude mcp add`, `codex mcp add`, `pi mcp add`) or a format-preserving
   editor with an atomic write.
4. **Marked blocks** in single-file instructions, only when nothing above works
   (`<!-- maia:begin <id> -->` … `<!-- maia:end <id> -->`).

| Surface           | Claude Code                                     | Codex                                                 | Pi                                                   | Cursor                                                           |
| ----------------- | ----------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| Skills, native    | `~/.claude/skills`, `.claude/skills`            | `~/.agents/skills`, `.agents/skills`, `.codex/skills` | `~/.pi/agent/skills`, `.pi/skills`, `.agents/skills` | `.cursor/skills`, `.agents/skills` (also reads `.claude/skills`) |
| Skills, at launch | `--plugin-dir`; SDK `plugins`, `skills`         | app-server `skills/extraRoots/set`                    | `--skill`; SDK `additionalSkillPaths`                | `--plugin-dir`                                                   |
| Instructions      | `CLAUDE.md`, `.claude/rules/*.md` (`@` imports) | `AGENTS.md` per directory, 32 KiB cap                 | `AGENTS.md`, `APPEND_SYSTEM.md`                      | `.cursor/rules/*.mdc`, `AGENTS.md`                               |
| MCP               | `.mcp.json`, `~/.claude.json` (JSON)            | `[mcp_servers]` in `config.toml` (TOML)               | `~/.pi/agent/mcp.json`, `.pi/mcp.json`               | `~/.cursor/mcp.json`, `.cursor/mcp.json`                         |
| Subagents         | `.claude/agents/*.md`                           | `agents/*.toml`                                       | none (prompt templates)                              | `.cursor/agents/*.md`                                            |
| Hooks             | settings `hooks`                                | `hooks.json` (needs trust)                            | none (extensions)                                    | `hooks.json` (camelCase events)                                  |
| Permissions       | `permissions.allow/ask/deny`                    | approval and sandbox policy, `rules/*.rules`          | none                                                 | CLI `permissions.allow/deny`                                     |
| Home override     | `CLAUDE_CONFIG_DIR`                             | `CODEX_HOME`                                          | `PI_CODING_AGENT_DIR`                                | none documented                                                  |

**Portable formats.** Skills use the Agent Skills fields (`name` equal to the
directory, `description`, `license`, `compatibility`, `metadata`) plus
`disable-model-invocation`, with relative paths in bodies; Claude-only body
syntax is not portable. MCP is emitted as JSON or TOML per harness, with the
harness's own environment-reference syntax (Codex has none). Permissions have
no common model: each adapter translates and `config.plan` reports what loses
meaning. Emit the smallest file set that covers each harness once
(`.agents/skills` covers Codex, Pi and Cursor; `.claude/skills` covers Claude)
and check that no harness loads one Skill twice.

## Skills: installer and discovery

**Installer: the `skills` CLI** (`vercel-labs/skills`). Maia runs it through
`npx` with an exact pinned version, never `latest`:

```text
DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 \
  npx --yes skills@<pinned> add <source> --skill <name> -a <agent>... [-g] --copy -y
```

- Only `config.apply` runs it; `.maia` stays the source of truth (which
  skills, from where, which version, which scope and harnesses). After each
  run Maia checks the installed digests against the CLI's lock files
  (`skills-lock.json` per project, `.skill-lock.json` per user) and records
  them in its manifest; `config.drift` compares the same digests.
- The pin moves only through a reviewed change, to a release that meets the
  repository's minimum dependency age ([release process](../release.md)).
  Telemetry is always off and copies are always used (`--copy`).
- It covers shared and orchestrator-only Skills. Worker-only Skills are
  still injected at launch, and MCP, instructions and permissions still go
  through Maia's own adapters.
- Before the first release, verify and pin with tests: it never overwrites a
  hand-written Skill of the same name; exit codes and a machine-readable
  `list`; no Skill is loaded twice when both `.agents/skills` and
  `.claude/skills` exist (Cursor reads both); behavior offline and on Windows.
  A missing network or npm cache fails `config.apply` with a stated reason.

**Discovery fallback to `.agents/skills`.** Maia's own agent loads Skills in
this order, the first name found winning (as Pi does), and reports shadowed
names:

1. `<project>/.maia/skills` (pinned);
2. `.agents/skills` from the working directory up to the repository root;
3. `~/.maia/skills`;
4. `~/.agents/skills`.

Fallback Skills are not pinned, so they load only in a Project the user has
marked trusted, a decision recorded once. Each Session receipt lists the
Skills it loaded with their digests, and `config.import` can pin a fallback
Skill into `.maia`. Worker Sessions keep the Skills resolved at launch. Maia
projects Skills separately only for harnesses that do not read
`.agents/skills`, such as Claude Code (`.claude/skills`).

## Ownership rules

1. **Manifest.** Per machine: harness, scope, path, kind (file, directory,
   entry, block), key, source revision and the digest of what Maia wrote.
2. **Compare-and-set.** Write only when the target is absent or still has the
   digest Maia wrote; re-read just before the atomic rename.
3. **Never delete what Maia did not write.** Remove a managed item only while
   it is unchanged.
4. **Harness-owned keys stay untouched**: Claude's local approvals, Codex's
   `[hooks.state]`, project trust and tool approvals, Pi's `/mcp` toggles.
   They are overlays, not drift. Maia never writes a trust hash.
5. **Drift** goes through preview and an explicit choice: adopt into `.maia`,
   overwrite after a backup, detach, or skip.
6. **One Skill name everywhere**, recorded in the manifest and
   `metadata.maia-id`.
7. **Copies, not symlinks**, by default (harness edit tools, Windows and
   approval prompts break on symlinks); directories are staged and renamed
   into place.
8. **Merge, never replace.** Edit keyed entries; never rewrite a whole MCP map
   or hooks list, and never leave `.bak` copies beside harness files. Each
   adapter ships recorded fixtures of its harness's files and a `--check`
   mode.

## Projects, git and Nodes

- Generated project files are committed by default, so new worktrees and
  teammates without Maia still work; CI checks them with `config.drift`. A
  source-only mode writes ignores to `.git/info/exclude`. Files people edit
  (`.claude/settings.json`, `.codex/config.toml`) are never ignored.
- First run scans every known path read-only, classifies items as identical,
  conflicting or user-only, and offers `config.import`.
- Each Node applies the control Node's desired configuration (a versioned
  digest) with its own adapters and overrides, and reports the applied digest,
  drift, missing tools or versions, and missing accounts.
- After a write, live Sessions are told where the harness allows it
  (`reloadPlugins`, `setMcpServers`, `config/mcpServer/reload`,
  `skills/list`); otherwise the change applies to the next Session.

## Unverified

Each adapter re-verifies its harness before it ships. Open points:

- Cursor: MCP precedence, live reload, de-duplication across skills
  directories.
- Codex: hook reload and local plugin enabling.
- Claude Code: whether it follows symlinked skill directories.
- Gemini, othertool3 and Copilot surfaces.
