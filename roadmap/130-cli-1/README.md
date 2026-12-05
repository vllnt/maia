## CLI-1: Coherent CLI surface

Bar: every `maia` and `maia-node` command follows one grammar: the same global options, the same
confirmation flags, the same names for the same concepts, machine output on every command, and
documented exit codes, all checked from the typed command tree for `maia` and from the `maia-node` usage lists in
`services/node/src/command-line` for `maia-node`. Every command and subcommand has
`--help` with usage, flags, examples and exit codes; `--help --json` matches the `cli-help.json`
reference; `maia help agents` is the concise how-to-drive-Maia guide for AI agents.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 0 grammar-lint findings; 100% of leaves with `--help` and `--json`;
100% of commands and subcommands with usage, flags, examples and exit codes in `--help`; 0 drift
between `--help --json` and `cli-help.json`; `maia help agents` ships and matches the reference;
100% of two-phase commands with the same three confirmation flags; 10 documented exit codes and 0
undocumented; `--no-input` never prompts; 1 generated reference for both binaries; 0 harness
literals in the CLI grammar.

