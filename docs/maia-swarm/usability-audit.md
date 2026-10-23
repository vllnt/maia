# Codex and Claude Code usability audit

Status: audit of 2 October 2026 on `f1868f8`, with the quick wins it found
fixed ([decision](../decisions.md#d-070)). It asks one question: how fast does
a newcomer get from a checkout to Claude Code or Codex driving a fan-out of
Codex and Claude Code workers through Maia, and where does a person or an LLM
brain get stuck?

**Method.** Every run used throwaway state: a temporary `MAIA_HOME` and Node
runtime root, the fake vendor executors of
[`fake-executors.ts`](../../services/node/src/testing/fake-executors.ts), and
Codex CLI 0.160.0 and Claude Code 2.1.287 with a temporary `HOME` and
`CODEX_HOME`. Nothing signed in, read a credential or reached the owner's Node.
The numbers come from the end-to-end test
[`coordinator-mcp.integration.test.ts`](../../services/node/src/testing/coordinator-mcp.integration.test.ts),
which drives the built `maia mcp` the way a brain does and fails when the loop
grows.

## Journeys

1. **Install and first run.** From a fresh clone to `maia status` reporting
   ready takes 9 commands (clone, `cd`, `pnpm dev:setup`, `dev:doctor`,
   `dev:cli`, `dev:worktree create`, `cd`, `dev:node`, `maia status`), and 7
   more to a first Session: two `maia login`, two `integration … plan` and
   `apply` pairs, and `maia project add` (now `maia project register`).
   Friction: `pnpm dev:cli` never
   checked that `~/.local/bin` is on `PATH`, and an unavailable Node gave no
   next step (both fixed). The README showed only the isolated dev Node, which
   a brain started in another repository cannot reach, because `maia` there
   uses the default profile (now documented).
2. **Accounts.** `maia login`, `login codex --name` (device code) and
   `login claude` (terminal only) read well. Each new account allows 2
   concurrent Sessions, so a fan-out of 3 on one account failed with "busy,
   limited or used up" without naming the full account (fixed: the error lists
   each account, such as `codex-1: full 2/2`, and the next step).
3. **Claude Code as the brain.** The plugin and marketplace pass
   `claude plugin validate`, and `maia mcp` lists its tools. The Skill's loop
   (discover, fan out 2 Codex and 2 Claude Code workers, join, read answers,
   interrupt one turn, stop and resume one worker, observe, read a receipt):

   | Measure                         | Before this pass                   | Now                    |
   | ------------------------------- | ---------------------------------- | ---------------------- |
   | Tool calls, besides polls       | 43 (counted from the old Skill)    | 35                     |
   | Interrupt                       | failed, and failed the Session     | settles `interrupted`  |
   | Largest tool result             | 2.3 KiB (`node_status`)            | 1.5 KiB (`observe`)    |
   | Result bytes for the whole loop | about 33 KiB                       | 27 KiB (≈ 6.8k tokens) |
   | `tools/list`, once per brain    | 15.4 KiB (≈ 3.9k tokens, 25 tools) | same                   |
   | Latency per call (fakes)        | 3–26 ms; `initialize` 111 ms       | same                   |
   | Ids from results the brain uses | Workspace, 4 Sessions, 6 turns     | same                   |

   The brain also chooses 17 command ids. Polls (re-reading a starting
   Session or a running turn) come on top and depend on the real workers;
   with the fakes there were none. The whole test, Node start included, runs
   in about 4 seconds.

4. **Codex as the brain.** "Codex Skill packaging pending" turned out to need
   no new package: Codex 0.160 reads `.claude-plugin/marketplace.json`, so
   `codex plugin marketplace add <checkout>` and `codex plugin add maia@maiaos`
   install the Skill (as `maia:maia-orchestration`) and register the `maia`
   MCP server. Without the plugin command, a `config.toml` entry and a linked
   Skill do the same
   ([setup](./external-executors.md#coordinator-plugin-and-maia-mcp)). A
   tooling test keeps the plugin in the shape both read.
5. **Docs.** The README reached a fan-out from Claude Code only; it now covers
   Codex and a Node on your real profile. The tool and Skill texts said
   `turn_interrupt` takes the turn's revision; the Node checks the Session's.

## Friction, ranked

| #   | Friction                                                                                                                                                                           | Status                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | Interrupting a Codex or Claude Code turn failed the whole Session: the turn worker settled the interrupted turn a second time; the next queued turn could also vanish from observe | Fixed, with scheduler regression tests and the end-to-end test                            |
| 2   | `turn_interrupt` was documented with the turn's revision; following the docs always failed with a conflict                                                                         | Fixed in the tool description, the Skill and the CLI reference                            |
| 3   | Revision tax: the old Skill re-read each Session before every send, stop and resume, and a conflict did not say the current revision                                               | Fixed: the Skill names the result that carries each revision; conflicts name the revision |
| 4   | `invalid_argument` said only "The command input is invalid."                                                                                                                       | Fixed: the message names each failing field, never its value                              |
| 5   | `node_unavailable` gave no next step                                                                                                                                               | Fixed: it says how to start the Node                                                      |
| 6   | "Every account is busy, limited or used up" named no account; the default cap of 2 Sessions per account stayed hidden                                                              | Fixed: the message names each account's state and how to free a slot                      |
| 7   | Codex packaging was listed as pending                                                                                                                                              | Fixed: documented, checked with Codex 0.160.0, guarded by a tooling test                  |
| 8   | `pnpm dev:cli` and `dev:doctor` did not notice `~/.local/bin` missing from `PATH`                                                                                                  | Fixed: both print the `export PATH` line                                                  |
| 9   | Mutation results embed the full receipt (about 40% of each 1 KiB result), and `tools/list` costs ≈ 3.9k tokens                                                                     | Next: compact results or a receipt reference; the test keeps the budget                   |
| 10  | A brain polls `session_show` until `running`, `turn_wait` holds at most 4 s per MCP call, and `turn_send` refuses a Session still starting                                         | Roadmap: S12a live lane, or a bounded wait for `running`                                  |

Smaller items:

- `connection_list` with `afterCursor: "0"` (the convention of the other
  lists) fails with "The connection does not exist." The tool description now
  says to omit it; the Node message is next, after S24 lands in
  `services/node/src/connection`.
- The CLI usage line `turn interrupt <turn-id> --expected-revision <revision>`
  does not say which revision; the line changes with the next help digest (it
  is now `session turn interrupt <turn-id> --expected-session-revision
<revision>`).
- Adding Projects and accounts has no MCP tool on purpose: a person does it
  ([coordinator tools](./external-executors.md#coordinator-plugin-and-maia-mcp)).

## Roadmap notes for the parallel slices

- **S5 write workers:** keep `session diff` and `session archive` results
  bounded like the others, and add a diff step to the end-to-end budget test.
  Worktree setup lengthens `starting`, which makes item 10 cost more polls.
- **S24 gateway Connections:** name a gateway account's state in the same
  per-account error, and fix the `connection_list` cursor message there.
- **S18 guards:** a fan-out guard error should name the limit and how to raise
  it, as the account error now does; a worker credential must not add ids the
  brain has to carry.
- **S19 Run ledger:** can take over the brain's bookkeeping of which turn
  belongs to which task; keep its results within the test's byte budget.
- **S12b `session.attach`:** serves people; a brain still needs a bounded wait
  for `running` and for turns, so item 10 stays open until S12a.
- **S10/S14 remote Nodes:** the same test can run against a remote Node once
  `maia mcp --node <name>` exists.

## Real dogfood checklist (owner, not run here)

```sh
cd ~/Github/maiaos && git pull && pnpm dev:setup && pnpm dev:cli
pnpm --filter "@maiaos/node..." build
node services/node/dist/bin/maia-node.mjs --desktop   # terminal 1: your real profile
maia status
maia login codex --name codex-1
maia login claude --name claude-1
maia integration plan codex && maia integration apply codex --plan <plan-id>
maia integration plan claude-code && maia integration apply claude-code --plan <plan-id>
maia connection usage show codex-1 --refresh
maia project register <path-to-repository>
cd <path-to-repository> && claude --plugin-dir ~/Github/maiaos/plugins/maia
codex plugin marketplace add ~/Github/maiaos && codex plugin add maia@maiaos && codex mcp list
codex   # then: "$maia:maia-orchestration start two Codex and two Claude Code workers …"
```
