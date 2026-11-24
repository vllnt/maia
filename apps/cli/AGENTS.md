# `@maiaos/cli` rules

Follow the root [AGENTS.md](../../AGENTS.md). This application is a thin,
agent-efficient product client of `@maiaos/sdk`, never a second backend. Read
the [CLI README](./README.md) and the
[CLI reference](https://maia-os.vllnt.com/en/docs/reference/cli) before changing commands.

- Node-facing commands use only public SDK entry points. Do not open IPC,
  credentials, descriptors, SQLite, Git, PTYs, runtimes, or desktop APIs here.
- Group commands by bounded product context and colocate their tests. Keep
  `src/index.ts` as dependency-light command composition, not a registry of
  parsing, formatting, transport, and domain implementations.
- The CLI never owns the Node lifecycle. The operator starts the Node
  (`maia-node --desktop`, for example through `pnpm dev:node`); Desktop does
  not spawn it either. Read and probe commands attach to a running Node; they
  must not spawn, stop, replace, or adopt it implicitly. The one exception is
  `node bootstrap` (`src/team-workspace/`): it starts an empty Node for the
  profile with a private bootstrap channel and stops it when the command ends
  ([D-136](https://maia-os.vllnt.com/en/docs/decisions#d-136)).
- Keep help/version on the dependency-light path. Load Node/Effect operational
  modules only for commands that need them, and measure cold-process latency
  before adding eager imports. Author each command once, as a leaf of a
  command-tree fragment in its feature's `tree/` scope (for example
  `src/session/tree/`); `src/command-tree/` holds the grammar, help and
  suggestions. The CLI dispatches from the tree, and help, usage errors,
  suggestions, completion and the parity checks read it. Paths are
  scope-first, noun then verb, with no aliases for retired paths. Human `help`
  is a section index; JSON `help` describes the whole tree without typed
  arguments, which each command's `--help --json` adds. Do not add `--agent`, `--fields` or `--include`.
- One name per concept, `-stdin` for a stdin input, one-letter short flags and
  lowercase kebab-case long flags: `scripts/quality/cli-grammar.mjs` fails a
  second spelling, so name a new option with the spelling its concept already
  has. A renamed option stays readable for one canary in
  `src/command-tree/deprecated.ts`.
- A two-phase command takes `--dry-run`, `--confirm-stdin` and `--yes`, one at
  a time. Read them with `readTwoPhaseMode` (or `readInputMode` for an
  `--input-stdin` leaf), never by hand. `--yes` previews, then confirms with the
  digest that preview returned, through the same SDK operations; it never
  skips the Node's checks. `src/command-tree/tree.test.ts` and
  `src/testing/testing.test.ts` fail a new two-phase usage that lacks a flag or
  ignores one.
- The release entry is a standalone tree-shaken executable under the hard
  ceiling `STANDALONE_CEILING_BYTES` in `src/bin/maia.test.ts`, with an
  external map, metafile, notices, and digest-bound SBOM. Each raise names its
  decision in the [decision log](https://maia-os.vllnt.com/en/docs/decisions) (the latest: D-181,
  D-161, D-160, D-148, D-147, D-142). Preserve its copied-artifact proof and measure both executable and
  package/install growth. The executable keeps the `@maiaos/agent` entry (the
  interactive agent and the login providers) and `@earendil-works/pi-tui`
  external and bundles `@maiaos/agent/config`: a managed install places the
  executable beside the agent package without its dependencies, and every
  Node-backed command must still run there
  (`runs a Node-backed command from a copy with nothing installed beside it`
  in `src/cli/cli.test.ts` proves it).
- Use Effect v4 for non-trivial command execution, cancellation, resources,
  timeouts, and typed operational failures. Keep parsing and formatting pure.
  Add XState only when the CLI owns a real interactive lifecycle with multiple
  legal states or externally observable race topology; a unary command is not
  such a lifecycle. Effect owns the actual concurrency, interruption,
  deadlines, supervision, queues, resources, and typed errors around that
  machine. Never duplicate machine state with manual flags or status switches.
- JSON/NDJSON output is a stable bounded API for LLMs and automation. Write one
  compact result to stdout, bounded structured failures to stderr, preserve
  stable exit categories, and never include credentials, paths, raw causes, or
  unbounded collections by default.
- Assume an LLM is a primary CLI operator. Commands are orthogonal tools with
  explicit inputs, stable schemas, bounded projections, receipts, cursors,
  capabilities, and machine-actionable errors. The caller is the brain: do not
  add hidden planning, intent inference, automatic multi-command workflows, or
  prose that forces a model to reverse-engineer state already available as a
  field.
- Prefer one complete primitive plus discoverable composition over overlapping
  convenience commands. Do not add flags, abstractions, or nested envelopes
  for imagined future agents; require a real use case and measure subprocess,
  byte, token, latency, and package-size cost. Convenience aliases must map to
  the same typed operation without introducing another semantic path.
- A leaf that the bot recipe, the quick start or the cutover uses is listed in
  `qualified-leaves.json` with what uses it; the change that adds its command
  adds it there, and the list never shrinks below the floor that
  `scripts/quality/cli-qualification.mjs` names. That check (run by
  `pnpm check:static`, `pnpm check:changed` and its tooling test) fails a listed leaf that no CLI
  test runs with its whole path in a call to the CLI, and
  `src/command-tree/command-tree.test.ts` fails one whose `--help --json`
  differs from its record in `maia help --json`.
- Unit-test syntax and presentation through injected SDK operations. Every
  activated node-facing command must also run through the exact built CLI and
  built node at a real authenticated boundary, with raw latency/output-byte
  evidence retained before budget assertions.
