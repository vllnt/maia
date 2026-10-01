# Maia CLI, Model Tool, and JSON Contract Reference

Status: normative target and migration reference. Commands marked **implemented
today** are observed in the current repository; target commands are ready for
vertical-slice implementation but are not implementation claims until generated
from `packages/protocol` and verified.

This is the single human-readable inventory for Maia CLI grammar, model-facing tools, JSON output, and overlap checks. Once implemented, it must be generated from or mechanically checked against the protocol operation registry.

Cross-domain schema, version, preview, receipt, event, cursor, worker, and
generation rules are defined in [Maia normative contracts](./contracts.md).
Deployment and live observability behavior are defined in
[Maia operations](../operations.md).

**Naming compatibility:** Workspace means the organizational scope; Execution
Environment means a checkout, worktree or admitted private working directory.
Current organizational `container.*` and execution `workspace.*` operations and
CLI projections retain their existing meanings. Future organizational
`workspace.*` and execution `environment.*` names require the
[versioned naming migration](./contracts.md#workspace-and-execution-environment-naming).
Existing IDs, history, confirmations and receipts are preserved; no current
command, field or example in this reference is silently reinterpreted.

## Contract rules

1. `packages/protocol` owns every operation ID, input/output schema, error, risk class, authority scope, event, and receipt policy.
2. One public command maps to one operation, except interactive renderers that compose read-only operations explicitly.
3. CLI, SDK, HTTP, voice tools, and native model tools project the same operation-owned `data` shape.
4. JSON goes to stdout. Human diagnostics go to stderr.
5. Lists are bounded and cursor-paginated.
6. Consequential mutations require exact identifiers, expected revisions, idempotency keys, preview/confirmation when applicable, and receipts.
7. Credentials, prompt bodies, hidden reasoning, raw audio, and unredacted provider payloads never appear in JSON.
8. The CLI has no public Factory, Fleet, Workflow, Bot, or Subagent command root. Session-local tasks exist only through the `task` model tool and `/task` interactive command; they are not Swarm scheduling resources.

## Global grammar

```text
maia [--json | --jsonl] [--profile <name>] [--node <endpoint>] [--timeout-ms <ms>] <command>
```

`--json` returns one snapshot/result envelope. `--jsonl` is valid only for streaming commands and emits one event envelope per line followed by a terminal summary. Human interactive mode uses neither flag. All `list` operations accept `[--limit <1..100>] [--after <cursor>]`; narrower maxima shown below win.

The implemented local runtime selector uses the leading form
`maia --profile <name> <node-backed-command>`. It selects an existing Maia Node
profile for that invocation only; it is not a configuration profile or a
Session/workspace execution profile. Omitting it selects `default`. A
command-owned `--profile` after the command retains that command's meaning.
Help, version, recovery, and Agent reject the runtime selector. An unprefixed
`maia agent ...` forwards every following token unchanged.

Mutation options use the same spelling everywhere:

```text
--expected-revision <positive-integer>
--command-id <idempotency-key>
--confirmation-token-stdin
```

Large prompts, messages, answers, patches, and secrets use bounded stdin flags. They are not accepted as shell arguments when that would leak or truncate content.

The CLI authenticates before dispatch and never accepts `--actor` as authority. Node derives actor/principal/device/Project grants from the authenticated transport. Non-operator cross-Project queries require explicit authorized Project IDs; omitting a Project filter is not an “all” selector.

Definition references are namespaced and unambiguous: `builtin:<id>`,
`user:<id>`, or `project:<project-id>/<id>`. A short Project definition ID is
accepted only when the same command contains an exact `--project`. Runtime
resources use the registry prefix grammar and are never inferred from display
names.

## External record-only interactions (source candidate)

The bounded R1a source slice adds five human/operator CLI operations, separate
from activation-bound `run question` and future model-tool interaction designs:

```text
maia [--json] [--profile <name>] interaction create --input-stdin
maia [--json] [--profile <name>] interaction list <project-id> <session-id> [--status <pending|answered|cancelled|expired>] [--limit <1..100>] [--after <cursor>]
maia [--json] [--profile <name>] interaction show <interaction-id>
maia [--json] [--profile <name>] interaction respond --input-stdin
maia [--json] [--profile <name>] interaction cancel --input-stdin
```

Each command maps to its same-named `interaction.*` operation through the SDK.
Mutations use exact protocol parameter JSON (128 KiB/32 chunks), including the
caller-chosen `commandId` and required revisions. They accept no actor claim,
activation, callback, executable UI, confirmation proof or `--yes`. Creation uses
an existing idle Session and exact Project; answers remain record-only through
later Session activity. Invocation attachments are denied by Node, not hidden
merely in help metadata. This is not permission to answer on a person's behalf.

Lists require both IDs, apply row and 64 KiB encoded-byte limits, and expose no
answers. Show/respond expose the same authenticated principal's detail. Human
output escapes literal text. Reconcile unknown or malformed mutation results
with the original command ID (`maia receipt show`) and an authoritative
`interaction show`; never automatically create another command or infer approval.

See the [CLI usage and limits](../../apps/cli/README.md#external-questions-and-recorded-answers-source-candidate)
and [protocol contract](../../packages/protocol/src/interaction/README.md).
Source implementation is not native Desktop, remote or release qualification.

## Maia Agent surface reference

This section is intentionally divided by caller. Read [Agent CLI](#agent-cli-shell-and-process-surface), [interactive commands](#interactive-user-commands-human-only), and [internal model tools](#model-tool-catalogue-llm-only) as three independent registries.

`maia agent` is Pi rebranded for Maia. Its interaction and extension semantics follow standalone Pi, while Maia owns the command prefix, configuration/state namespace, safety boundary, and durable services. Pi extensions are the sole Agent plugin model: the same extension can register tools, slash commands, CLI flags, shortcuts, renderers, providers, and lifecycle hooks without a Maia-specific compatibility layer.

Maia Agent exposes three different surfaces:

| Surface             | Caller                        | Syntax                 | Contract owner                                           |
| ------------------- | ----------------------------- | ---------------------- | -------------------------------------------------------- |
| process launch      | shell/user/process supervisor | `maia agent ...` flags | CLI parser and activation schema                         |
| interactive command | human inside an Agent session | `/command ...`         | command registry projecting protocol/local UI operations |
| model tool          | LLM only                      | JSON Schema tool call  | protocol tool-action registry                            |

A launch flag never becomes a model tool. A slash command is never inserted into the model's tool schema. A tool is never callable by typing its raw JSON unless an interactive command explicitly projects the same operation.

### Observed Maia Agent implementation today

The current repository implements this launch grammar:

```text
maia agent [--continue] [-e | --extension <path>]
           [-ne | --no-extensions]
           [--model <provider/model>] [--thinking <level>]
           [--print | --json-events] [--no-session] [--verbose]
           [extension-defined flags] [--] [prompt]
maia agent extension digest <path>
```

`-ne` and `--no-extensions` have standalone Pi semantics: discovered executable extensions are skipped without resolving configured Project extension paths, while explicit `-e`/`--extension` inputs may still load. Reviewed Maia kernel extensions remain registered, and Skills plus `AGENTS.md` still load; this is an extension-only recovery switch rather than a second Agent mode.

Loaded extensions use Pi's native runtime. Their registered tools enter the model tool catalogue, their slash commands enter the interactive command registry, and their registered long flags are validated and delivered to the extension. Explicit CLI paths are resolved against the launch directory. Project-discovered extensions remain digest-pinned Maia resources; Maia never falls back to `~/.pi` or an installed `pi` command.

It uses Pi's current interactive command renderer and currently registers these model tools:

```text
read bash edit write grep find ls task goal process
```

The first seven are official Pi built-ins. `task`, `goal`, and `process` are Maia extensions. Their current returned `details` objects are ad-hoc implementation DTOs and are not target protocol contracts. Project-pinned extensions can currently add tools, but the target built-in contract below does not inherit arbitrary ambient extension registrations.

### Agent CLI: shell and process surface

#### Target Agent launch flags

The target keeps the standalone Pi launch grammar under the `maia agent` prefix, including model/provider selection, session selection, output modes, tool narrowing, `@file` inputs, explicit resources, resource-discovery switches, prompt composition, export, and extension-defined long flags. Maia-specific connection and managed-Session selection may add flags only where Pi has no equivalent; they must not replace native extension behavior with another plugin grammar.

Representative form:

```text
maia agent
  [--provider <provider>] [--model <model>] [--thinking <level>]
  [--continue | --resume | --session <id-or-path>]
  [--print | --mode <text|json|rpc>] [--no-session]
  [--tools <names> | --no-tools | --no-builtin-tools]
  [-e | --extension <path>] [-ne | --no-extensions]
  [--skill <path>] [--prompt-template <path>] [--theme <path>]
  [extension-defined flags] [@files...] [messages...]
```

Local mode is an in-process Session. Durable/background work uses `maia session start` or `maia session attach`; local Pi-compatible session files are not Node receipts or durable control-plane truth. Resource paths and settings live under Maia-owned locations, never `~/.pi`. `--tools` can narrow active tools but cannot grant a Maia server operation that policy denied. JSON and JSONL output retain Maia's bounded machine-output contracts at the product boundary.

### Interactive user commands: human only

Commands marked **operation** return the normal `maia.cli.v1` envelope when suffixed by `--json`; `meta.surface` is `agent-command`. Commands marked **local UI** never mutate Node or the workspace and return `maia.agent-command.v1` when JSON is meaningful. Human rendering otherwise stays implementation-specific because the terminal UI will be rebuilt independently.

| Command                                                                   | Kind                    | Canonical operation/data                                                  |
| ------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `/help [command] [--json]`                                                | local UI                | command names, usage, availability, schema digests                        |
| `/status [--json]`                                                        | operation               | local activation or `status.show` projection                              |
| `/session [--json]`                                                       | operation/read          | exact Session identity, mode, revision, usage, context digest             |
| `/model list [--json]`                                                    | operation/read          | `model.list` bounded catalog                                              |
| `/model use <connection-id> <model-id> [--json]`                          | local narrowing         | selects an allowed model for the next local activation; no operation ID   |
| `/thinking <level> [--json]`                                              | local activation        | effective thinking level and activation revision                          |
| `/login <provider> --name <name> [--json]`                                | operation               | `connection.login`; secret/device flow stays outside command output       |
| `/logout <connection-id> [--json]`                                        | operation               | `connection.logout` with confirmation when required                       |
| `/connection list [--json]`                                               | operation/read          | redacted `connection.list` projection                                     |
| `/connection show <id> [--json]`                                          | operation/read          | redacted `connection.show` projection                                     |
| `/connection test <id> [--json]`                                          | operation/read          | redacted `connection.test` projection                                     |
| `/tools [--json]`                                                         | local activation        | registered tools, actions, source, grant, availability, schema digest     |
| `/context inspect [path] [--json]`                                        | operation/read          | `context.inspect` manifest                                                |
| `/context lint [path] [--json]`                                           | operation/read          | `context.lint` diagnostics                                                |
| `/context explain <source-id> [--json]`                                   | operation/read          | `context.explain` source metadata                                         |
| `/skills [--json]`                                                        | operation/read          | eligible Skill metadata only                                              |
| `/skill load <skill-ref> [--json]`                                        | operation/local context | exact Skill digest, measurements, next-turn activation disposition        |
| `/task <create,list,get,update,archive-completed> … [--json]`             | operation               | exact `session.task.*` result or receipt                                  |
| `/goal <show,rewrite,update,verify,pause,resume,done,abandon> … [--json]` | operation               | exact `session.goal.*` result or receipt                                  |
| `/process <start,list,output,write,stop,clear> … [--json]`                | operation               | exact `execution.process.*` result; absent without profile                |
| `/agent <start,list,inspect,send,wait,stop> … [--json]`                   | operation               | exact `session.*` result or receipt                                       |
| `/inbox <list,read> … [--json]`                                           | operation/read          | bounded Session messages with thread/reply/delivery fields                |
| `/interaction <list,show,respond,cancel> … [--json]`                      | operation               | pending questions/confirmations; `respond` answers questions only         |
| `/mcp <status,search,describe> … [--json]`                                | operation/read          | allowlisted MCP metadata; configuration stays outside Agent Session       |
| `/memory <list,search,get> … [--json]`                                    | operation/read          | authorized bounded memory references/content                              |
| `/doctor <check,advise> … [--json]`                                       | operation               | deterministic diagnostics or Maintenance proposals                        |
| `/trace <tail,verify> … [--json]`                                         | operation/read          | authorized redacted trace records/integrity                               |
| `/compact [focus] [--json]`                                               | operation/local context | compaction digest, retained range, token/byte measurements                |
| `/reload [--json]`                                                        | operation/preview       | candidate config/context snapshot and diagnostics; never silent admission |
| `/interrupt [--json]`                                                     | operation               | cancellation request/acknowledgement, not fabricated completion           |
| `/copy`                                                                   | local UI                | copies the latest allowed assistant text; no JSON/persistence             |
| `/detach`                                                                 | attached renderer only  | `session.attachment.close`; durable Session continues                     |
| `/export <path> [--json]`                                                 | operation               | redacted Session export manifest/receipt with create-new semantics        |
| `/new`                                                                    | local UI                | disposes current local Session and creates a fresh local identity         |
| `/quit`                                                                   | local UI                | disposes the process after bounded cleanup                                |

Commands do not mirror every model action mechanically. For example, the model can call `web_search`, while the user normally asks the Agent in prose; provider/MCP configuration mutations stay in the outer CLI. `/detach` has no model-tool equivalent because model execution does not own client attachments. Native Pi commands and extension-registered slash commands remain part of local `maia agent`; Maia may restrict operations such as sharing at the authorization boundary rather than by inventing a second command API.

Representative operation-backed command output:

```json
{
  "schemaVersion": "maia.cli.v1",
  "operationId": "session.task.create",
  "requestId": "req_01...",
  "ok": true,
  "data": {
    "task": {
      "taskId": "task_01...",
      "agentSessionId": "session_01...",
      "subject": "Verify the Agent tool contract",
      "lifecycleStatus": "pending",
      "revision": 1
    }
  },
  "meta": {
    "generatedAt": "2026-09-01T12:00:00.000Z",
    "surface": "agent-command",
    "pagination": null,
    "warnings": []
  },
  "receipt": { "operationId": "session.task.create", "outcome": "accepted" },
  "error": null
}
```

Local-UI command output, when requested, is intentionally separate and never carries a receipt:

```json
{
  "schemaVersion": "maia.agent-command.v1",
  "command": "/thinking",
  "requestId": "local_01...",
  "ok": true,
  "data": {
    "thinkingLevel": "medium",
    "activationRevision": 3
  },
  "error": null
}
```

UI-only commands cannot encode a workspace, Node, provider, or external mutation. If a command needs one, it must project a registered operation and use the normal CLI envelope.

### Interactive command subgrammar

Interactive commands use the attached/local Session implicitly and never accept
an actor, Project, workspace, Connection secret, or attachment ID from model
text. Mutating forms derive a command ID when omitted and use the currently
observed revision; a stale revision is shown and never retried silently.

```text
/task create --subject <text> [--description-stdin] [--active-form <text>]
/task list [--status <status>]
/task get <task-id>
/task update <task-id> [--subject <text>] [--description-stdin] [--active-form <text>] [--status <status>] --expected-revision <n>
/task archive-completed --expected-ledger-revision <n>

/goal show
/goal rewrite --objective-stdin [--next-stdin] --expected-revision <n|null>
/goal update [--next-stdin] [--success-stdin] [--constraints-stdin] --expected-revision <n>
/goal verify --evidence-stdin --expected-revision <n>
/goal pause|resume|done|abandon --expected-revision <n>

/process start --argv-stdin [--cwd <relative-path>] [--stdin <pipe|closed>]
/process list
/process output <process-id> [--after <cursor>]
/process write <process-id> --input-stdin --expected-revision <n>
/process stop <process-id> --expected-revision <n>
/process clear <process-id> --expected-revision <n>

/agent start <agent-ref> --instruction-stdin [--max-wall-time-ms <n>] [--max-tokens <n>] [--max-output-bytes <n>]
/agent list [--relation <child|parent|peer>]
/agent inspect <session-id>
/agent send <session-id> --behavior <ask-question|assign-work|reply|report-progress> [--thread <id>] [--reply-to <message-id>] --message-stdin --expected-revision <n>
/agent wait <session-id>... [--after-revision <n>] [--timeout-ms <n>]
/agent stop <session-id> --expected-revision <n>

/interaction list [--state <pending|answered|cancelled|expired>]
/interaction show <interaction-id>
/interaction respond <interaction-id> --answer-stdin --expected-revision <n>
/interaction cancel <interaction-id> --expected-revision <n>
/inbox list [--thread <id>] [--state <state>]
/inbox read <message-id>

/compact [--focus-stdin]
/reload
/interrupt
/export <path>
```

Text fields are at most 16 KiB, argv contains 1..128 elements and 32 KiB total,
and list results are bounded to 100. `/reload` only compiles a candidate and
shows its diff; managed admission remains a separate previewed operation.
`/compact` writes a compaction record containing source range, retained summary
digest, model/tokenizer, token counts, trigger, and resulting context digest.

## Target command index

### Inspection and contracts

```text
maia help [<family>]
maia version
maia status

maia operation preview <operation-id> --input-stdin
maia confirmation issue <preview-id>
maia confirmation consume <preview-id> --confirmation-token-stdin --command-id <id>

maia contract generate
maia contract check
maia contract fixtures verify
maia contract list [--surface <cli|model-tool|voice-tool|sdk|http>] [--limit <1..100>] [--after <cursor>]
maia contract show <operation-id>
maia contract export [--format <json-schema|openapi>] [--output <path>]

maia config list [--namespace <name>] [--limit <1..100>] [--after <cursor>]
maia config get <path>
maia config explain <path>
maia config sources [<path>]
maia config validate --scope user
maia config admit --scope user --snapshot-digest <digest> --expected-revision <n> [--command-id <id>]
maia config validate --scope project --project <project-id>
maia config admit --scope project --project <project-id> --snapshot-digest <digest> --expected-revision <n> [--command-id <id>]

maia capability list [--project <project-id>] [--capability <id>] [--status <enabled|revoked|expired>]
maia capability show <enablement-id>
maia capability enable <capability-id> --scope <typed-ref>... --expires-at <ISO-8601> --reason <text> [--adapter-digest <sha256>] --schema-digest <sha256> --policy-digest <sha256> --command-id <id>
maia capability revoke <enablement-id> --expected-revision <n> --reason <text> --command-id <id>
```

`operation preview` returns one exact `OperationPreviewV1`. `confirmation
issue` invokes the trusted local client ceremony and never prints a token.
`confirmation consume` reads the one-time proof from protected stdin and applies
only the previewed operation/input/targets/revisions. A script may instead use
the SDK confirmation channel; no command accepts confirmation proof as a normal
positional argument.

### Context and Skills

```text
maia context inspect [--agent <agent-ref>] [--project <project-id>] [--path <relative-path>]
maia context lint [--agent <agent-ref>] [--project <project-id>] [--path <relative-path>]
maia context explain <source-id> --snapshot-digest <digest>

maia skill list [--project <project-id>] [--eligible-for <agent-ref>] [--limit <1..100>] [--after <cursor>]
maia skill show <skill-ref> [--project <project-id>] --snapshot-digest <digest>
maia skill validate <skill-ref-or-path> [--project <project-id>]

maia doctor check [--project <project-id>] [--agent <agent-ref>] [--routine <routine-ref>]
maia doctor advise [--project <project-id>] [--since <timestamp>] [--command-id <id>]
maia doctor apply-safe <proposal-id> --snapshot-digest <digest> --expected-revision <n> [--command-id <id>]

maia trace list [--project <project-id>] [--agent <agent-ref>] [--session <agent-session-id>] [--routine <routine-ref>] [--since <timestamp>] [--until <timestamp>] [--limit <1..100>] [--after <cursor>]
maia trace tail --session <agent-session-id> [--after <stream-cursor>] [--heartbeat-ms <1000..30000>] [--max-buffered <1..1000>]
maia trace verify --project <project-id> [--session <agent-session-id>]
maia trace export --project <project-id> [--agent <agent-ref>] [--routine <routine-ref>] [--since <timestamp>] [--until <timestamp>] [--output <path>] --classification <class> --retention-ack <policy-id> [--command-id <id>]
maia trace purge <export-id> --expected-revision <n> [--command-id <id>]

maia eval run (--agent <agent-ref> | --routine <routine-ref>) --subject-digest <digest> --eval-digest <digest> [--project <project-id>] [--as-of <event-sequence>] [--since <timestamp>] [--until <timestamp>] [--sample-seed <integer>] [--connection <connection-id>] [--model <model-id>] [--command-id <id>]
maia eval list [--project <project-id>] [--agent <agent-ref>] [--routine <routine-ref>] [--limit <1..100>] [--after <cursor>]
maia eval show <evaluation-id>
maia eval compare <evaluation-id> <other-evaluation-id>
```

### Reusable semantic evaluation and scoped Agent tools

R10a adds a planned [shared evaluation primitive](../maia-node/architecture.md#shared-semantic-evaluation)
for bounded Choice/Score/Boolean questions on one supplied state. It is not the
Agent/Routine `eval.run` experiment above. Its operation IDs, named SDK methods,
CLI grammar and agent projection must be frozen and mechanically checked together
before this reference advertises them as callable. No `maia_evaluate` tool or new
CLI command is implemented or enabled by this paragraph.

Under this planned policy, internal Node callers and explicitly granted
coordinators/bots use the same owner/export/budget policy and typed result/failure
contract. Execution-worker projections omit direct evaluation access; central
routing/context/model setup may use Jev on their behalf. Inline questions are
allowed within the admitted capability; they do not load `EVAL.md`, install new
tools, rewrite templates or authorize paid fallback. Independent questions may
share a call; dependent rounds are cumulatively bounded. The CLI must support
bounded structured input and expose uncertainty, provenance and unknown outcomes
without sensitive provider payloads. Built CLI parity precedes agent/client use.

The planned readiness policy keeps unrelated manual Node/SDK/CLI controls usable
when a required LLM or Jev is unavailable. AI mode remains unavailable, without an
automatic deterministic or alternate-model AI fallback.

All existing and future catalog, Session, context and observation projections
respect the [coordinator visibility contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).
A Project cannot list/search/message siblings; a Workspace cannot discover other
Workspaces. Human portfolio access is separate from the receiving Agent's rights.
Same-Project peer operations remain subject to grants; cross-owner work uses
parent-mediated delegation, not a general peer bridge or an omitted-scope wildcard.

### Live observability

```text
maia observe health [--watch]
maia observe feed [--domain <agent|swarm|node|provider|voice|a2a|security|storage|scheduler>] [--importance <authoritative|diagnostic>] [--project <id>] [--session <id>] [--event-type <type>] [--include-content] [--after <cursor>] [--follow]
maia observe sessions [--project <id>] [--state <state>] [--watch]
maia observe session <session-id> [--after <cursor>] [--follow]
maia observe activations [--session <id>] [--state <state>] [--watch]
maia observe effects [--project <id>] [--state <state>] [--watch]
maia observe routines [--project <id>] [--watch]
maia observe queue [--project <id>] [--watch]
maia observe nodes [--watch]
maia observe providers [--connection <id>] [--watch]
maia observe voice [--session <id>] [--watch]
maia observe a2a [--project <id>] [--watch]
maia observe pipeline [--processor <id>] [--partition <0..31>] [--watch]
maia observe trace verify [--project <id>] [--deep]
```

Every command accepts `--json` for one bounded snapshot. `--watch` requires
`--jsonl` or a human renderer and supports `--after`, `--heartbeat-ms`, and
`--max-buffered`. `observe session` is the canonical causal turn timeline used
by the TUI and future mobile client. `maia monitor` is a migration alias for
`maia observe health --watch` and is not a separate data source.

`observe feed` is the normalized cross-domain observation stream. Repeatable
filters are intersected with current actor grants and the principal's owner
discovery ceiling; an omitted filter cannot broaden a coordinator scope. Human
portfolio reads do not populate model context with all Node data. Content is metadata/redacted by default
and `--include-content` requires a separate content grant. `observe pipeline`
is operator-only and exposes partitions, processor checkpoints, lag, gaps,
subscriber counts, queue utilization, and disconnections without payload
content. Applications should use one aggregate feed rather than one transport
connection per Session.

There is no `rules` command. `AGENTS.md` appears through context inspection and linting.

`doctor check` is deterministic and model-free. `doctor advise` may activate the configured Maintenance Agent. `apply-safe` accepts only an allowlisted mechanical proposal; semantic prompt/Skill/rubric changes require the normal human-reviewed patch path.

`trace export` defaults to owner-only Node state. An explicit `--output` is canonicalized under an authorized export root, rejects symlinks, and uses atomic create-new semantics. There is no `--force`; replacing an existing export requires a separate previewed operation. The receipt records destination digest, classification, redaction policy, and retention acknowledgement.

### Login, Connections, and models

`maia login` is the one sign-in (source candidate). It covers two kinds of
credentials:

- **Worker accounts** for Codex CLI and Claude Code. Maia Node owns them, and
  a vendor can have any number of named accounts.
- **Model providers for the Maia agent**, from Pi's catalog. Maia stores one
  credential per provider in `~/.maia/auth.json` (or `$MAIA_HOME/auth.json`),
  so a second sign-in to a provider replaces the first.

```text
maia login
maia login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..16>]
maia login <model-provider> [--api-key-stdin]
```

At a terminal, `maia login` lists both kinds and offers a keyboard menu: add a
Codex account, add a Claude Code account, sign a worker account in again, or
sign the Maia agent in to a model provider. Ctrl-C or Ctrl-D cancels the
current step. Without a terminal, or with `--json`, it prints the same list
(`login.list`: `accounts`, the signed-in `agentProviders` and the ids of the
`availableProviders`) and changes nothing.

`maia login claude|codex` proposes the next free name (`codex-1`, `codex-2`,
…) unless `--name` gives one, creates the Maia-managed account, runs the
vendor's own sign-in for its private root and shows its usage. An existing
Maia-managed name signs that account in again. Without a terminal or with
`--json`, `login codex` needs `--name`, so a retry reaches the same account; it
asks the Node for a device code and prints the link and code to open. Claude
Code signs in only from a terminal.

`maia login <model-provider>` runs Pi's own sign-in for that provider, such as
`vercel-ai-gateway`, `anthropic`, `openai-codex` or `github-copilot`. A
provider that offers both asks for a subscription (OAuth) or an API key; keys
never echo. A subscription prints the sign-in link and also accepts the pasted
code or redirect URL, so it works without a browser on the machine.
`--api-key-stdin` reads the key from standard input for agents and scripts and
never prints it; it never replaces a stored subscription. Maia refuses an
empty or multi-line key, and removes again a credential its own parser cannot
read. Errors show Maia's own message, never the provider's raw error. Model
providers belong to the Maia agent, so `--profile` does not apply to them.
`maia agent login` remains Pi's interactive `/login`.

The connection/model commands below remain target grammar.

```text
maia logout <connection-id> --expected-revision <n> [--command-id <id>]

maia connection list [--capability <model-inference|agent-execution|realtime-voice>] [--limit <1..100>] [--after <cursor>]
maia connection show <connection-id>
maia connection test <connection-id>

maia model list [--connection <connection-id>] [--capability <model-inference|realtime-voice>] [--limit <1..100>] [--after <cursor>]
maia model refresh <connection-id> [--command-id <id>]
maia model show <connection-id> <model-id>
```

`login` owns credential acquisition; `connection` owns safe metadata; `model` owns catalog data. These fields do not overlap.

Source candidate (vendor executor accounts, v1): named Codex CLI and Claude Code
accounts whose login stays in the vendor's own config root
([decision record](../maia-swarm/external-executors.md)).

```text
maia connection create --name <name> --executor <codex-cli|claude-code> --root <maia-managed|system-default> [--max-sessions <1..16>] [--command-id <id>]
maia connection list [--limit <1..100>] [--after <cursor>]
maia connection show <connection-id>
maia connection login <connection-id> [--device-code]
maia connection enable <connection-id> --expected-revision <revision> [--command-id <id>]
maia connection disable <connection-id> --expected-revision <revision> [--command-id <id>]
maia connection limit <connection-id> --max-sessions <1..16> --expected-revision <revision> [--command-id <id>]
maia connection usage <connection-id> [--refresh]
maia connection signin <connection-id> [--device-code] [--command-id <id>]
```

`maia login <claude|codex>` is the onboarding path for these accounts; the
`connection` commands manage them afterwards.

Sign-in works without a browser on the machine. Maia treats a shell as headless
when it runs over SSH (`SSH_CONNECTION`, `SSH_CLIENT` or `SSH_TTY` is set) or,
on Linux and BSD, without `DISPLAY` or `WAYLAND_DISPLAY`. Headless, Codex signs
in with its device code (`--device-code` forces it anywhere): open the printed
link on any device and enter the code. Claude Code prints a sign-in link and
waits for the code that page shows; paste it back into the terminal.
`connection signin` follows the same rule for the code the Node returns.

Each Claude Code account keeps
its own login: Claude stores one Keychain entry per `CLAUDE_CONFIG_DIR`. Every
command that takes `<connection-id>` also accepts the account's name.

`connection usage` shows the last usage snapshot: plan, the 5-hour and weekly
windows (percent used and reset time) and any vendor reset credits.
`--refresh` reads the vendor now; for Codex the Node runs the approved `codex
app-server` for that account, while Claude Code reports usage from the
Sessions Maia runs on the account. `connection signin` asks the Node to start a
Codex sign-in and prints the link or device code to open, for a Node on another
machine or a client without a terminal.

`connection login` runs the vendor's own sign-in with only that account's
variable set (`CODEX_HOME` or `CLAUDE_CONFIG_DIR`) or, for a system-default
account, unset. For Codex it is "Sign in with ChatGPT"; `--device-code` uses the
device-code flow for a remote machine. Output never includes account paths or
credentials, and each ChatGPT or Claude account is its own Connection.

Before a Codex executor Session can launch, a person approves the exact local
Codex binary (source candidate):

```text
maia integration codex plan
maia integration codex status
maia integration codex apply <plan-id> [--command-id <id>]
maia integration codex remove [--command-id <id>]
```

`plan` records the executable path, identity and SHA-256 that `apply` makes
active; a changed or replaced binary no longer matches and fails closed until it
is planned and applied again.

Claude Code executor Sessions need the same approval of the local `claude`
binary (source candidate):

```text
maia integration claude-code plan
maia integration claude-code status
maia integration claude-code apply <plan-id> [--command-id <id>]
maia integration claude-code remove [--command-id <id>]
```

`plan` copies the resolved `claude` binary into a Maia-owned file and plans
that copy, because the official installer keeps a second hard link to the
current version; Sessions keep launching the approved copy until a new version
is planned and applied.

### Projects and Agent definitions

```text
maia project add <repository> [--name <name>] [--command-id <id>]
maia project inventory
maia project sync --inventory-digest <digest> --expected-registry-revision <n> [--command-id <id>]
maia project list [--limit <1..100>] [--after <cursor>]
maia project show <project-id>
maia project validate <project-id-or-path>
maia project snapshot <project-id>
maia project admit <project-id> --snapshot-digest <digest> --expected-revision <n> [--command-id <id>]
maia project roster <project-id> [--limit <1..100>] [--after <cursor>]
maia project hold <project-id> --expected-revision <n> [--command-id <id>]
maia project resume <project-id> --expected-revision <n> [--command-id <id>]
maia project drain <project-id> --expected-revision <n> [--command-id <id>]
maia project archive <project-id> --expected-revision <n> [--command-id <id>]
maia project unarchive <project-id> --expected-revision <n> [--command-id <id>]
maia project relocation preview <project-id> --inventory-digest <digest> --expected-revision <n>
maia project relocation apply <project-id> <preview-id> --confirmation-token-stdin --command-id <id>

maia agent [run] [--agent <agent-ref>] [--connection <connection-id>] [--model <model-id>] [--thinking <level>] [--workspace <path>] [--tools <narrowing-allowlist>] [--prompt-stdin | -- <prompt>] [--print | --json | --jsonl] [--verbose]
maia agent list [--project <project-id>] [--limit <1..100>] [--after <cursor>]
maia agent show <agent-ref> [--project <project-id>]
maia agent validate <agent-ref-or-path> [--project <project-id>]
```

`project inventory` reads and validates the user-level `~/.maia/projects.jsonc` candidate without changing Node. `project sync` applies only that exact digest through the normal preview/confirmation, registry CAS, idempotency, and receipt contract. `project add` canonicalizes one root and composes a CAS update to `projects.jsonc` plus the same `project.inventory.sync`; it is not a separate registry mutation path. Omitted entries remain unchanged; sync has no implicit delete/archive/hold behavior.

`agent` describes definitions and local execution. With no recognized subcommand it launches local mode; an argument prompt therefore follows `--`. Stateful managed instances use the `session` family, matching the public Agent Session concept.

Drain blocks admission and settles live reservations, assignments, ticks, and
effects. Archive is rejected until those blockers are zero. Unarchive is
reversible only when root identity and the last admitted snapshot remain valid;
otherwise it returns a candidate requiring normal admission. Relocation never
comes from an editor save and always uses the previewed inventory digest.

### Agent Sessions and team communication

```text
maia session start <agent-ref> --project <project-id> --expected-tree-revision <n> [--parent <agent-session-id> --expected-parent-revision <n>] [--connection <connection-id>] [--model <model-id>] [--executor <executor-ref>] [--max-wall-time-ms <n>] [--max-tokens <n>] [--max-output-bytes <n>] --prompt-stdin --command-id <id>
maia session list [--project <project-id>] [--parent <agent-session-id>] [--home] [--status <status>] [--limit <1..100>] [--after <cursor>]
maia session show <agent-session-id>
maia session attach <agent-session-id> [--after <event-cursor>] [--view-only]
maia session send <agent-session-id> --behavior <ask-question|assign-work|reply|report-progress> [--thread <thread-id>] [--reply-to <message-id>] --expected-revision <n> --message-stdin --command-id <id>
maia session wait <agent-session-id>... [--after-revision <n>] [--timeout-ms <ms>]  # 1..8 Session IDs
maia session events <agent-session-id> [--limit <1..100>] [--after <event-cursor>] [--stream-after <event-cursor>] [--heartbeat-ms <1000..30000>] [--max-buffered <1..1000>]
maia session interrupt <agent-session-id> --activation <activation-id> --expected-revision <n> --command-id <id>
maia session stop <agent-session-id> --expected-revision <n> [--command-id <id>]
maia session archive <agent-session-id> --expected-revision <n> [--command-id <id>]
maia session child detach-to-project <agent-session-id> --expected-parent-revision <n> --expected-child-revision <n> --expected-tree-revision <n> --command-id <id>
maia session activation list <agent-session-id> [--state <state>] [--limit <1..100>] [--after <cursor>]
maia session activation show <activation-id>
maia session activation reconcile <activation-id> --expected-revision <n> --command-id <id>
```

When an Agent definition declares `homeSession: true`, the target uniqueness key
is owner kind/identity plus Agent definition. The Project-only grammar shown here
obtains that Project's canonical home Session; it cannot activate global/Workspace
owners until R3 adds their compatible explicit contract. No ad-hoc flag converts
another Agent into a home Session or supplies a synthetic operator Project.

`session attach` is human-interactive only. It calls `session.attachment.open`,
then composes the returned snapshot with an event stream using the minimal Pi
SDK TUI described in the Agent architecture. It creates one ephemeral client
attachment and exposes `/detach`, which calls `session.attachment.close`;
closing the terminal performs best-effort close followed by expiry cleanup.
Detach closes only the renderer/subscription and never changes Session
lifecycle. There is no standalone `session detach` shell command in v1 because
the active client owns its attachment. `--json` with `attach` is invalid;
automation uses `observe session`, `session show`, and `session events`.
`--stream-after`, `--heartbeat-ms`, and `--max-buffered` are valid only with
`--jsonl`; snapshot mode uses `--after` and `--limit`.

| Attachment operation           | Complete input                                                                                    | Canonical output                                                              | Risk/receipt                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------- |
| `session.attachment.open`      | `agentSessionId`, optional `afterEventCursor`, requested modes, renderer kind/version, dimensions | `attachment`, Session snapshot/watermark, `streamDescriptor`                  | authenticated ephemeral control; no durable receipt |
| `session.attachment.heartbeat` | current-client `attachmentId`, acknowledged cursor                                                | renewed expiry and acknowledged cursor                                        | idempotent ephemeral control; no durable receipt    |
| `session.attachment.close`     | exact current-client `attachmentId`                                                               | `attachmentId`, `closed`, `closedAt`; Session state omitted because unchanged | idempotent ephemeral control; no durable receipt    |
| `session.attachment.revoke`    | operator, exact attachment ID, reason, preview/confirmation                                       | revoked attachment observation                                                | consequential control; receipt                      |

Typed failures include unauthorized Session/mode, invalid or expired cursor, attachment limit, attachment not owned by client, and stream unavailable. Neither operation accepts a Session revision because it cannot mutate the Session aggregate.

### Routines and Swarm

```text
maia routine list [--project <project-id>] [--limit <1..100>] [--after <cursor>]
maia routine show <routine-ref> [--project <project-id>]
maia routine validate <routine-ref-or-path> [--project <project-id>]
maia routine enable <routine-ref> --project <project-id> --expected-revision <n> [--command-id <id>]
maia routine disable <routine-ref> --project <project-id> --expected-revision <n> [--command-id <id>]
maia routine trigger <routine-ref> --project <project-id> --expected-revision <n> [--command-id <id>]
maia routine ticks <routine-ref> --project <project-id> [--state <state>] [--limit <1..100>] [--after <cursor>]
maia routine reconcile <tick-id> --expected-revision <n> --command-id <id>

maia swarm status [--project <project-id>] [--limit <1..100>] [--after <cursor>]
maia swarm health
maia swarm watch [--project <project-id>] [--after <stream-cursor>] [--heartbeat-ms <1000..30000>] [--max-buffered <1..1000>]
maia swarm queue [--project <project-id>] [--state <state>] [--limit <1..100>] [--after <cursor>]
maia swarm reservation show <reservation-id>
maia swarm reservation cancel <reservation-id> --expected-revision <n> --command-id <id>
maia swarm talk [--administrator-session <agent-session-id>] [--voice-connection <connection-id>] [--model <model-id>] [--command-id <id>]
maia swarm talk stop <voice-session-id> [--command-id <id>]

maia node list [--state <state>] [--limit <1..100>] [--after <cursor>]
maia node enroll preview --pairing-code-stdin --node-evidence-stdin
maia node enroll apply <preview-id> --confirmation-token-stdin --command-id <id>
maia node drain <node-id> --expected-revision <n> --command-id <id>
maia node handoff preview <agent-session-id> --to-node <node-id> --expected-assignment-revision <n>
maia node handoff apply <preview-id> --confirmation-token-stdin --command-id <id>
maia node backup preview
maia node backup create <preview-id> --confirmation-token-stdin --command-id <id>
maia node backup list [--limit <1..100>] [--after <cursor>]
maia node backup verify <backup-id-or-path>
maia node restore verify <backup-path>
maia node restore apply <restore-preview-id> --confirmation-token-stdin --command-id <id>

maia a2a peer list [--project <id>] [--limit <1..100>] [--after <cursor>]
maia a2a peer enroll --project <id> --agent-card <https-url> --policy-stdin --expected-project-revision <n> --command-id <id>
maia a2a peer revoke <peer-id> --expected-revision <n> --command-id <id>
maia a2a task list [--project <id>] [--state <state>] [--limit <1..100>] [--after <cursor>]
maia a2a task show <a2a-task-id>
maia a2a task reconcile <a2a-task-id> --expected-revision <n> --command-id <id>
```

The former `swarm bridge` command/operation proposal is superseded and excluded
from v1 grammar and result catalogs. Parent-mediated delegation is the only
cross-owner coordinator path; it cannot be re-enabled by a generic grant.

`swarm talk` is the high-level global voice cockpit, not the only permitted
conversation target. It attaches to the durable Swarm Administrator Session;
R7 separately qualifies same-target voice attachment in Workspace/Project
coordinator, worker and ordinary Session views, each with default text input.
The realtime provider session is ephemeral and is not a second orchestration
Session. Start returns a public voice Session plus a
single-use transport ticket; the provider token is delivered only through the
authenticated client broker and never printed. Start and stop are receipted
operations; retrying either reuses the same `--command-id`.

### Receipts

```text
maia receipt list [--limit <1..100>] [--after <cursor>] [--actor <actor-id>] [--operation <operation-id>] [--since <timestamp>] [--until <timestamp>]
maia receipt show <command-id>
```

### Delivery tiers

The exhaustive grammar is the target registry, not a promise to ship every family in the first slice.

| Tier                   | Families                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core V1                | `help`, `version`, `status`, `operation`, `confirmation`, `login/logout`, `connection`, `model`, `project`, `agent`, `session`, `receipt`                |
| Orchestration V1       | `routine`, `swarm status/watch/queue/reservation`, Project roster/home Sessions, `a2a`                                                                   |
| Operator/diagnostic    | `contract`, `config`, `capability`, `context`, `skill`, `doctor`, `trace`, `eval`, `observe`, Node lifecycle/backup                                      |
| Remote execution       | Execution Node enrollment, inventory, environment preparation, placement, drain and recovery; registry/SDK/Node/CLI slices precede UI or optional brains |
| Later qualified client | `swarm talk` voice                                                                                                                                       |

Operator families may remain release-disabled until their protocol/authority/storage vertical slice exists. They do not move under another `admin` product root; availability is machine-readable in `help`.

Remote execution is the planned [MN0–MN5 single-domain worker-pool sequence](../../ROADMAP.md#multi-server-worker-execution-within-one-control-domain),
not a voice-dependent or multi-Control-Node client feature. MN0 freezes exact
startup mode, registered operation IDs, CLI grammar, bounds, confirmation and
receipt fixtures before exposing commands. No new callable command spelling is
claimed here. It requires verified owner/managed admin authority and separate
Execution Node machine grants; the current local bearer is insufficient. Initial
worker qualification is read-only; remote shell/coding remains blocked on the
separate qualified OS containment adapter, not enabled by CLI placement.

## Shared JSON contracts

### CLI envelope

Every `--json` invocation returns exactly one object:

```json
{
  "schemaVersion": "maia.cli.v1",
  "operationId": "session.show",
  "requestId": "req_01...",
  "ok": true,
  "data": {},
  "meta": {
    "generatedAt": "2026-09-01T12:00:00.000Z",
    "surface": "cli",
    "pagination": null,
    "warnings": []
  },
  "receipt": null,
  "error": null
}
```

Invariants:

- `ok: true` requires `error: null`.
- `ok: false` requires `data: null` and a non-null `error`.
- `receipt` is non-null only when the operation registry declares a receipt.
- `meta.surface` is `cli`, `agent-command`, `model-tool`, `voice-tool`, `sdk`, or `http`; it never changes the operation-owned `data` schema.
- `meta.pagination` is always present and is `null` for non-paginated results.
- `data` never repeats `operationId`, request transport fields, receipt evidence, or error data.

### Pagination

```json
{
  "pagination": {
    "limit": 50,
    "nextCursor": "cur_01...",
    "hasMore": true
  }
}
```

Cursors are opaque. Consumers must not infer IDs, timestamps, or sequence numbers from them.

### JSONL stream envelope

```json
{
  "schemaVersion": "maia.stream.v1",
  "operationId": "session.events",
  "streamId": "stream_01...",
  "sequence": 42,
  "kind": "event",
  "data": { "event": {} },
  "streamCursor": "scur_01...",
  "terminal": false
}
```

`kind` is `snapshot`, `event`, `heartbeat`, `gap`, `error`, or `summary`. Sequence is monotonic within one stream connection; domain ordering remains `(streamOwnerId, eventSequence)`. Reconnect uses `streamCursor`. A retention gap emits `gap` with `EVENT_CURSOR_EXPIRED` and a fresh bounded snapshot cursor. Exceeding `maxBuffered` terminates with `STREAM_BUFFER_EXCEEDED`; events are never dropped silently. The final `summary` line sets `terminal: true` and includes the last cursor and observed aggregate revision.

For `observe.feed`, `data` is one `ObservationBatchV1`. Its watermark contains
logical partition sequences and coverage; the envelope `sequence` orders only
frames on the current connection. `kind: "gap"` distinguishes retention reset,
authorization-policy change, and a source-side `observation.gap`. Diagnostic
coalescing/drop counts are explicit. A client never infers cross-partition
causal order from frame position.

```json
{
  "schemaVersion": "maia.stream.v1",
  "operationId": "observe.feed",
  "streamId": "stream_01...",
  "sequence": 17,
  "kind": "event",
  "data": {
    "records": [
      {
        "schemaVersion": "maia.observation.v1",
        "observationId": "observation_01...",
        "domain": "agent",
        "importance": "authoritative",
        "eventType": "session.activation.running",
        "nodeId": "node_01...",
        "nodeEpoch": 4,
        "partitionId": 7,
        "partitionSequence": 4219,
        "ownerType": "agent-session",
        "ownerId": "session_01...",
        "ownerSequence": 250,
        "projectId": "project_01...",
        "sessionId": "session_01...",
        "activationId": "activation_01...",
        "attemptId": "attempt_01...",
        "effectId": null,
        "commandId": "command_01...",
        "receiptId": "receipt_01...",
        "connectionId": "connection_01...",
        "causationId": "event_01...",
        "correlationId": "correlation_01...",
        "classification": "project",
        "occurredAt": "2026-09-01T12:00:00.000Z",
        "observedAt": "2026-09-01T12:00:00.020Z",
        "schemaRef": "maia://events/session.activation.running/v1",
        "payloadDisposition": "inline",
        "payload": { "lifecycleStatus": "running", "revision": 13 },
        "artifactRef": null,
        "coalescedRecordCount": 0,
        "droppedRecordCountBefore": 0
      }
    ],
    "resolvedFilterDigest": "sha256:...",
    "watermark": {
      "topologyRevision": 1,
      "partitionSequences": [{ "partitionId": 7, "sequence": 4219 }],
      "evidenceProjectedThrough": [{ "partitionId": 7, "sequence": 4219 }],
      "coverage": "complete"
    },
    "coalescedRecordCount": 0,
    "droppedRecordCount": 0,
    "heartbeat": false
  },
  "streamCursor": "obscur_01...",
  "terminal": false
}
```

### Receipt

```json
{
  "schemaVersion": "maia.receipt.v1",
  "receiptId": "receipt_01...",
  "commandId": "cmd_01...",
  "operationId": "session.stop",
  "actorId": "actor_01...",
  "projectId": "project_01...",
  "normalizedInputDigest": "sha256:...",
  "outcome": "applied",
  "targets": [
    {
      "targetType": "session",
      "targetId": "session_01...",
      "priorRevision": 7,
      "resultRevision": 8,
      "disposition": "stopping"
    }
  ],
  "eventIds": ["event_01..."],
  "effectIds": [],
  "evidenceDigest": "sha256:...",
  "createdAt": "2026-09-01T12:00:00.000Z"
}
```

The receipt proves the accepted/rejected operation outcome, not downstream completion unless its `outcome` says `completed` and the operation contract allows synchronous completion.

### Error

```json
{
  "code": "EXPECTED_REVISION_MISMATCH",
  "message": "The Agent Session revision changed.",
  "retryable": false,
  "details": {
    "targetId": "session_01...",
    "expectedRevision": 7,
    "observedRevision": 8
  }
}
```

Error `details` has a schema per error code. Raw upstream payloads and secrets are excluded.

### Exit codes and interruption

| Code | Meaning                                                                   |
| ---: | ------------------------------------------------------------------------- |
|    0 | successful result or cleanly completed stream                             |
|    2 | CLI syntax/stdin/schema error before dispatch                             |
|    3 | unauthenticated or unauthorized                                           |
|    4 | CAS/idempotency/target conflict                                           |
|    5 | blocked interaction, confirmation, policy, or outcome-unknown             |
|    6 | Node/provider/executor temporarily unavailable                            |
|    7 | caller timeout or interruption; remote outcome may require reconciliation |
|    8 | integrity/internal error                                                  |

Timeout or Ctrl-C stops client waiting and requests cancellation only when the command contract says so. It never rewrites an accepted mutation as failed. JSON/JSONL returns the last request/receipt/cursor and a typed partial or outcome-unknown error. Idempotency replay returns the original result/receipt with `meta.replayed: true`.

## Operation output catalogue

Each row defines the top-level fields inside `data`. Referenced DTOs are canonical protocol schemas; commands must not invent alternative shapes.

| Operation                         | `data` fields                                                                                                                                                                       | Receipt                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `help.index`                      | `name`, `version`, `registryDigest`, `families[]`                                                                                                                                   | no                         |
| `help.family`                     | `name`, `version`, `family`, `usages[]` with availability                                                                                                                           | no                         |
| `version.show`                    | `cliVersion`, `protocolVersion`, `build`                                                                                                                                            | no                         |
| `status.show`                     | `node`, `protocol`, `storage`, `workerSupervisor`, `swarm` compact health projections                                                                                               | no                         |
| deprecated `monitor.watch`        | alias projection of `observe.health`; never a second stream                                                                                                                         | no                         |
| `operation.preview`               | one `OperationPreviewV1`                                                                                                                                                            | no                         |
| `confirmation.issue`              | `previewId`, `ceremonyId`, display fields, expiry; never proof/token                                                                                                                | no                         |
| `confirmation.consume`            | target operation data plus consumed preview ID                                                                                                                                      | target operation policy    |
| `contract.generate`               | `registryDigest`, `generatedArtifacts[]`, `changed`, `diagnostics[]`                                                                                                                | no                         |
| `contract.fixtures.verify`        | `registryDigest`, `verified`, `operationCount`, `fixtureCount`, `diagnostics[]`                                                                                                     | no                         |
| `contract.check`                  | `registryDigest`, `valid`, `diagnostics[]`, `counts`                                                                                                                                | no                         |
| `contract.list`                   | `contracts[]` with operation/surfaces/risk/owner                                                                                                                                    | no                         |
| `contract.show`                   | `contract` including input/output/error/event/receipt schema refs                                                                                                                   | no                         |
| `contract.export`                 | `format`, `registryDigest`, `artifact`                                                                                                                                              | no                         |
| `config.list`                     | `entries[]` with path, safe scalar or `{digest, byteSize, redacted}`, source                                                                                                        | no                         |
| `config.get`                      | one schema-classified safe entry; prompt/secret/content fields return metadata only                                                                                                 | no                         |
| `config.explain`                  | `path`, classified resolved metadata/value, `layers[]`, `winner`, `diagnostics[]`                                                                                                   | no                         |
| `config.sources`                  | `sources[]` with scope/path/digest/loaded                                                                                                                                           | no                         |
| `config.validate`                 | `scope`, `valid`, `candidateSnapshotDigest`, `diagnostics[]`, `resourceDigests[]`                                                                                                   | no                         |
| `config.admit`                    | `scope`, `admittedSnapshotDigest`, `revision`                                                                                                                                       | yes                        |
| `capability.list`                 | `enablements[]`, registry revision and filter digest                                                                                                                                | no                         |
| `capability.show`                 | one `CapabilityEnablementV1` and current evidence status                                                                                                                            | no                         |
| `capability.enable`               | one enabled `CapabilityEnablementV1`                                                                                                                                                | yes                        |
| `capability.revoke`               | one revoked `CapabilityEnablementV1`, fenced scope/effect summary                                                                                                                   | yes                        |
| `context.inspect`                 | `manifest` (`maia.context-manifest.v1`)                                                                                                                                             | no                         |
| `context.lint`                    | `valid`, `manifestDigest`, `diagnostics[]`, `budgets`                                                                                                                               | no                         |
| `context.explain`                 | `source` with kind/path/reason/digest/measurements/trust/load trigger                                                                                                               | no                         |
| `skill.list`                      | `skills[]` metadata only                                                                                                                                                            | no                         |
| `skill.show`                      | `skill` metadata, declared resources, eligibility; body excluded unless explicitly requested by a future operation                                                                  | no                         |
| `skill.validate`                  | `valid`, `skillRef`, `digest`, `diagnostics[]`, `measurements`                                                                                                                      | no                         |
| `doctor.check`                    | `valid`, `snapshotDigest`, `diagnostics[]`, `budgets`, `coverage`                                                                                                                   | no                         |
| `doctor.advise`                   | `maintenanceSessionId`, `doctorSnapshotDigest`, `proposals[]`, `evaluationRefs[]`                                                                                                   | yes                        |
| `doctor.apply-safe`               | `proposalId`, `safeActionId`, `applied`, `changedDerivedState[]`, `resultingDigests[]`, `revision`                                                                                  | yes                        |
| `trace.list`                      | `traces[]` compact records/references; bounded and redacted                                                                                                                         | no                         |
| `trace.tail`                      | JSON snapshot: bounded records; JSONL: immutable trace stream                                                                                                                       | no                         |
| `trace.verify`                    | `valid`, `manifestDigest`, `segments[]`, `diagnostics[]`                                                                                                                            | no                         |
| `trace.export`                    | `exportId`, `manifestPath`, `manifestDigest`, `evidenceManifestDigest`, `recordCount`, `redactionPolicyId`, `contentClassification`, `retentionExpiresAt`, `sourceAuthority: false` | yes                        |
| `trace.purge`                     | `exportId`, `purged`, `tombstoneDigest`, `revision`                                                                                                                                 | yes                        |
| `eval.run`                        | `evaluationId`, `subject`, `traceQueryDigest`, `rubricDigest`, `lifecycleStatus`                                                                                                    | yes                        |
| `eval.list`                       | `evaluations[]`                                                                                                                                                                     | no                         |
| `eval.show`                       | `evaluation` with metrics, rubric scores, evidence refs, diagnostics, proposals                                                                                                     | no                         |
| `eval.compare`                    | `comparable`, `comparabilityTuple`, `differences`, `diagnostics[]`                                                                                                                  | no                         |
| `observe.health`                  | `health`, `checks[]`, `storage`, `evidenceLag`, `workers`, `providers`, `queues`; stream emits changes                                                                              | no                         |
| `observe.feed`                    | `records[]`, `resolvedFilterDigest`, `watermark`, `coverage`, coalesced/dropped counters; stream emits `ObservationBatchV1`                                                         | no                         |
| `observe.sessions`                | `sessions[]`, exact filter digest and snapshot watermark; stream emits lifecycle changes                                                                                            | no                         |
| `observe.session`                 | `session`, `activation`, `attempt`, `timeline[]`, `evidenceWatermark`, `coverage`; stream emits causal timeline items                                                               | no                         |
| `observe.activations`             | `activations[]` with Session/attempt/assignment/budget/terminal references                                                                                                          | no                         |
| `observe.effects`                 | `effects[]` with recovery class/state/reconciler/receipt/evidence references                                                                                                        | no                         |
| `observe.routines`                | `routines[]`, latest/pending ticks and scheduler lag                                                                                                                                | no                         |
| `observe.queue`                   | `entries[]`, Project deficit/weight, reservations, queue age and blocker                                                                                                            | no                         |
| `observe.nodes`                   | `nodes[]` with registration/heartbeat/capability/load/assignment projection                                                                                                         | no                         |
| `observe.providers`               | `connections[]`, catalog/evidence freshness, attempts, rate limits, circuit, usage/spend                                                                                            | no                         |
| `observe.voice`                   | redacted `voiceSessions[]` and turn/tool/receipt lifecycle; no audio or unredacted transcript                                                                                       | no                         |
| `observe.a2a`                     | `peers[]`, `tasks[]`, delivery/cursor/reconciliation health                                                                                                                         | no                         |
| `observe.pipeline`                | `partitions[]`, `processors[]`, checkpoints/lag/gaps, ingress queues, subscribers/disconnections; no domain payload content                                                         | no                         |
| `observe.trace.verify`            | integrity/chain/outbox/projection checks and remediation diagnostics                                                                                                                | no                         |
| `connection.login`                | `connection`, `verification`; never tokens                                                                                                                                          | yes                        |
| `connection.logout`               | `connectionId`, `revoked`, `revision`                                                                                                                                               | yes                        |
| `connection.list`                 | `connections[]` redacted metadata                                                                                                                                                   | no                         |
| `connection.show`                 | `connection` redacted metadata                                                                                                                                                      | no                         |
| `connection.test`                 | `connectionId`, `verified`, `transportCapabilities[]`, `capabilityEvidenceDigests[]`, `latencyMs`, `checkedAt`, `diagnostics[]`                                                     | no                         |
| `model.list`                      | `connectionId`, `catalogRevision`, `models[]`, `refreshedAt`                                                                                                                        | no                         |
| `model.refresh`                   | `connectionId`, `priorCatalogRevision`, `catalogRevision`, `modelCount`, `refreshedAt`                                                                                              | yes                        |
| `model.show`                      | `model` with exact ID, provider, capabilities, context limits if observed, evidence timestamp                                                                                       | no                         |
| renderer `project.add`            | returns `project.inventory.sync` data for one added locator; not a distinct operation ID                                                                                            | through inventory sync     |
| `project.inventory.inspect`       | `sourcePath`, `inventoryDigest`, `candidateRegistryRevision`, `projects[]`, `diff`, `diagnostics[]`, `valid`                                                                        | no                         |
| `project.inventory.sync`          | `inventoryDigest`, `addedProjectIds[]`, `relocatedProjectIds[]`, `unchangedProjectIds[]`, `registryRevision`                                                                        | yes                        |
| `project.list`                    | `projects[]`                                                                                                                                                                        | no                         |
| `project.show`                    | `project`                                                                                                                                                                           | no                         |
| `project.validate`                | `valid`, `candidateSnapshotDigest`, `doctorDiagnostics[]`, `resourceDigests[]`                                                                                                      | no                         |
| `project.snapshot`                | `projectId`, `admittedSnapshot`, `observedCandidateSnapshot`, `lifecycleStatus`                                                                                                     | no                         |
| `project.admit`                   | `projectId`, `admittedSnapshotDigest`, `lifecycleStatus`, `revision`                                                                                                                | yes                        |
| `project.roster`                  | `projectId`, `agents[]`, `homeSessions[]`, `routines[]` compact references                                                                                                          | no                         |
| `project.hold`                    | `projectId`, `lifecycleStatus`, `revision`                                                                                                                                          | yes                        |
| `project.resume`                  | `projectId`, `lifecycleStatus`, `revision`                                                                                                                                          | yes                        |
| `project.drain`                   | `projectId`, `lifecycleStatus`, blockers, drain deadline, `revision`                                                                                                                | yes                        |
| `project.archive`                 | `projectId`, `lifecycleStatus`, tombstone/evidence references, `revision`                                                                                                           | yes                        |
| `project.unarchive`               | `projectId`, `lifecycleStatus`, root/snapshot validation, `revision`                                                                                                                | yes                        |
| `project.relocation.preview`      | exact old/new identity, blockers, target revisions, expiry                                                                                                                          | no                         |
| `project.relocation.apply`        | `projectId`, canonical root evidence, registry/Project revisions                                                                                                                    | yes                        |
| `agent.run.local`                 | local-only execution; final JSON/summary has `localSession`, `result`, `usage`, `contextManifestDigest`; no durability claim                                                        | local receipt ledger only  |
| `agent.list`                      | `agents[]` definition summaries                                                                                                                                                     | no                         |
| `agent.show`                      | `agent` resolved definition metadata; no secret or loaded Skill body                                                                                                                | no                         |
| `agent.validate`                  | `valid`, `agentRef`, `snapshotDigest`, `diagnostics[]`, `contextBudgetEstimate`                                                                                                     | no                         |
| `session.task.create`             | `task`, `ledgerRevision`                                                                                                                                                            | yes                        |
| `session.task.list`               | `agentSessionId`, `tasks[]`, `ledgerRevision`                                                                                                                                       | no                         |
| `session.task.get`                | `task`, `ledgerRevision`                                                                                                                                                            | no                         |
| `session.task.update`             | `task`, `ledgerRevision`                                                                                                                                                            | yes                        |
| `session.task.archive-completed`  | `archivedTaskIds[]`, `ledgerRevision`                                                                                                                                               | yes                        |
| `session.goal.show`               | `goal` or `{lifecycleStatus: "none"}`                                                                                                                                               | no                         |
| `session.goal.rewrite`            | `goal`                                                                                                                                                                              | yes                        |
| `session.goal.update`             | `goal`                                                                                                                                                                              | yes                        |
| `session.goal.verify`             | `goal`, `verification`                                                                                                                                                              | yes                        |
| `session.goal.pause`              | `goal`                                                                                                                                                                              | yes                        |
| `session.goal.resume`             | `goal`                                                                                                                                                                              | yes                        |
| `session.goal.done`               | `goal`                                                                                                                                                                              | yes                        |
| `session.goal.abandon`            | `goal`                                                                                                                                                                              | yes                        |
| `session.start`                   | `agentSession`                                                                                                                                                                      | yes                        |
| `session.list`                    | `agentSessions[]`                                                                                                                                                                   | no                         |
| `session.show`                    | `agentSession`                                                                                                                                                                      | no                         |
| `session.attachment.open`         | `attachment` with exact Session/client/modes/cursors/expiry, `agentSession` snapshot, `streamDescriptor`                                                                            | no; ephemeral control      |
| `session.attachment.heartbeat`    | `attachmentId`, acknowledged cursor, renewed expiry                                                                                                                                 | no; ephemeral control      |
| `session.attachment.close`        | `attachmentId`, `closed`, `closedAt`; Session lifecycle is unchanged                                                                                                                | no; ephemeral control      |
| `session.attachment.revoke`       | `attachmentId`, `revoked`, `reason`, `revokedAt`                                                                                                                                    | yes                        |
| `session.send`                    | `messageId`, `agentSessionId`, `acceptedRevision`, `wakeDisposition`                                                                                                                | yes                        |
| `session.wait`                    | `changed[]`, `timedOut`, `observedAt`                                                                                                                                               | no                         |
| `session.events`                  | `agentSessionId`, `events[]`                                                                                                                                                        | no                         |
| `session.stop`                    | `agentSessionId`, `lifecycleStatus`, `revision`                                                                                                                                     | yes                        |
| `session.archive`                 | `agentSessionId`, `archived`, `revision`                                                                                                                                            | yes                        |
| `session.interrupt`               | `agentSessionId`, `activationId`, request/ack state, `revision`                                                                                                                     | yes                        |
| `session.child.detach-to-project` | child/parent/root IDs, relation/tree/Session revisions, replacement reservation                                                                                                     | yes                        |
| `session.activation.list`         | `activations[]`                                                                                                                                                                     | no                         |
| `session.activation.show`         | `activation`, `attempts[]`, assignment/reservation/effect summary                                                                                                                   | no                         |
| `session.activation.reconcile`    | `activationId`, observed/reconciled state, evidence, `revision`                                                                                                                     | yes                        |
| `interaction.create`              | blocked result with actor-bound `interaction` and receipt                                                                                                                           | yes                        |
| `interaction.show`                | `interaction` safe projection                                                                                                                                                       | no                         |
| `interaction.respond`             | `interaction`, `responseDigest`, `wakeDisposition`, `revision`                                                                                                                      | yes                        |
| `interaction.cancel`              | `interactionId`, `lifecycleStatus`, `revision`                                                                                                                                      | yes                        |
| `routine.list`                    | `routines[]`                                                                                                                                                                        | no                         |
| `routine.show`                    | `routine`                                                                                                                                                                           | no                         |
| `routine.validate`                | `valid`, `routineRef`, `digest`, `diagnostics[]`, `nextTicks[]`                                                                                                                     | no                         |
| `routine.enable`                  | `routineRef`, `enabled`, `revision`                                                                                                                                                 | yes                        |
| `routine.disable`                 | `routineRef`, `enabled`, `revision`                                                                                                                                                 | yes                        |
| `routine.trigger`                 | `routineRef`, `tickId`, `disposition`, `agentSessionId`, `scheduledAt`                                                                                                              | yes                        |
| `routine.ticks`                   | `routineRef`, `ticks[]`, scheduler watermark                                                                                                                                        | no                         |
| `routine.reconcile`               | `tickId`, reconciled state, Session/activation/evidence references, `revision`                                                                                                      | yes                        |
| `swarm.status`                    | `swarm`, `projects[]`, `queues`, `capacity`, `budgets`, `blockedQuestions[]` bounded summary                                                                                        | no                         |
| `swarm.health`                    | `components[]`, `degraded`, `checkedAt`                                                                                                                                             | no                         |
| `swarm.watch`                     | JSON snapshot: bounded admission events; JSONL: Swarm admission stream                                                                                                              | no                         |
| `swarm.queue`                     | `entries[]`, Project weights/deficits, age, blockers                                                                                                                                | no                         |
| `swarm.reservation.show`          | `reservation`, settlement/usage/evidence                                                                                                                                            | no                         |
| `swarm.reservation.cancel`        | `reservationId`, state, released amounts, `revision`                                                                                                                                | yes                        |
| `voice.session.start`             | public voice Session, `voiceTransportTicketId`, transport/endpoint/audience/expiry; no credential/token                                                                             | yes                        |
| `voice.session.stop`              | `voiceSessionId`, `stoppedAt`, `transcriptDisposition`, `rawAudioRetained: false`                                                                                                   | yes when remotely mutating |
| `node.list`                       | `nodes[]` registration/heartbeat/capability/load projection                                                                                                                         | no                         |
| `node.enroll.preview`             | Node evidence, requested grants, risks, expiry                                                                                                                                      | no                         |
| `node.enroll.apply`               | `node`, certificate fingerprint/expiry and registration revision; no private key                                                                                                    | yes                        |
| `node.drain`                      | `nodeId`, lifecycle, assignments/handoffs/blockers, `revision`                                                                                                                      | yes                        |
| `node.handoff.preview`            | placement/handoff plan, source/destination evidence, revisions, expiry                                                                                                              | no                         |
| `node.handoff.apply`              | `handoff`, assignment/lease epochs and `revision`                                                                                                                                   | yes                        |
| `node.backup.preview`             | schema/registry/key manifest, estimated bytes, blockers, expiry                                                                                                                     | no                         |
| `node.backup.create`              | `backup`, manifest/digest/watermark/path/verification state                                                                                                                         | yes                        |
| `node.backup.list`                | `backups[]`                                                                                                                                                                         | no                         |
| `node.backup.verify`              | `backupId`, valid, manifests/digests/keys/integrity diagnostics                                                                                                                     | no                         |
| `node.restore.verify`             | restore plan, compatibility, required keys, target path, diagnostics                                                                                                                | no                         |
| `node.restore.apply`              | restore ID, reconciliation state, endpoint switch disposition                                                                                                                       | yes                        |
| `a2a.peer.list`                   | `peers[]` safe trust/grant/capability metadata                                                                                                                                      | no                         |
| `a2a.peer.enroll`                 | `peer`, Agent Card/evidence/grant digests, `revision`                                                                                                                               | yes                        |
| `a2a.peer.revoke`                 | `peerId`, revoked/fenced state, `revision`                                                                                                                                          | yes                        |
| `a2a.task.list`                   | `a2aTasks[]` external/internal identity and normalized status                                                                                                                       | no                         |
| `a2a.task.show`                   | `a2aTask`, updates/artifacts/Session/activation lineage                                                                                                                             | no                         |
| `a2a.task.reconcile`              | `a2aTaskId`, reconciled state/cursors/evidence, `revision`                                                                                                                          | yes                        |
| `receipt.list`                    | `receipts[]`                                                                                                                                                                        | no                         |
| `receipt.show`                    | `receipt`                                                                                                                                                                           | no                         |

## Canonical DTO ownership

### Project

```json
{
  "projectId": "project_01...",
  "name": "maiaos",
  "repository": { "kind": "git", "root": "/absolute/path", "head": "..." },
  "lifecycleStatus": "active",
  "coordinatorAgentRef": "project:project_01.../coordinator",
  "coordinatorSessionId": "session_01...",
  "revision": 4,
  "createdAt": "2026-09-01T10:00:00.000Z",
  "updatedAt": "2026-09-01T12:00:00.000Z"
}
```

Project contains repository and lifecycle identity. It does not embed full Agent definitions, Sessions, Routines, queue state, or credentials.

### Agent definition summary

```json
{
  "agentRef": "project:project_01.../reviewer",
  "projectId": "project_01...",
  "displayName": "Reviewer",
  "role": "specialist",
  "homeSession": true,
  "childCompletionPolicy": "wait",
  "modelPolicy": {
    "connectionId": "connection_01...",
    "modelId": "openai/..."
  },
  "eligibleSkillRefs": ["project:project_01.../review"],
  "toolGrantIds": ["workspace.file.read", "workspace.search.grep"],
  "snapshotDigest": "sha256:...",
  "revision": 2
}
```

`role` is display/coordination metadata, not authority. Full prompt or Skill bodies are excluded.

### Session task

```json
{
  "taskId": "task_01...",
  "agentSessionId": "session_01...",
  "subject": "Verify the Agent tool contract",
  "description": "Check every tool schema and result example.",
  "activeForm": "Verifying Agent tools",
  "lifecycleStatus": "in-progress",
  "revision": 3,
  "createdAt": "2026-09-01T10:00:00.000Z",
  "updatedAt": "2026-09-01T12:00:00.000Z"
}
```

Tasks are bounded planning records owned by one Agent Session. They do not execute themselves, allocate Swarm capacity, grant authority, replace child Sessions, or form a dependency graph.

### Session goal

```json
{
  "agentSessionId": "session_01...",
  "objective": "Deliver implementation-ready Maia documentation",
  "next": "Implement the first protocol vertical slice",
  "success": ["Every command and tool has one checked contract"],
  "constraints": ["Keep one native Agent harness"],
  "lifecycleStatus": "active",
  "verification": {
    "lifecycleStatus": "not-run",
    "evidenceRefs": []
  },
  "revision": 2,
  "updatedAt": "2026-09-01T12:00:00.000Z"
}
```

One Session has at most one non-terminal Goal. `done` requires verification evidence or an explicit unverified-completion policy; model prose alone never becomes verified evidence.

### Interaction and response

```json
{
  "interactionId": "interaction_01...",
  "kind": "selection",
  "projectId": "project_01...",
  "agentSessionId": "session_01...",
  "activationId": "activation_01...",
  "requestingActorId": "agent:reviewer",
  "subject": "Choose the release target",
  "body": "Select one admitted environment.",
  "options": [
    { "optionId": "staging", "label": "Staging" },
    { "optionId": "production", "label": "Production" }
  ],
  "answerSchemaDigest": "sha256:selection-schema",
  "lifecycleStatus": "pending",
  "expiresAt": "2026-09-01T12:15:00.000Z",
  "revision": 1,
  "createdAt": "2026-09-01T12:00:00.000Z",
  "answeredAt": null
}
```

`interaction.respond` returns the same projection with `lifecycleStatus: "answered"`, plus `responseDigest`, `respondingActorId`, and `wakeDisposition`. The answer value is disclosed only to actors authorized for the interaction; list projections never contain it. Confirmation interactions use a different one-time `confirmation.consume` proof and cannot be answered through this operation.

### Agent Session

```json
{
  "agentSessionId": "session_01...",
  "agentRef": "project:project_01.../reviewer",
  "projectId": "project_01...",
  "parentSessionId": "session_parent...",
  "homeSession": true,
  "executor": {
    "kind": "maia-native",
    "connectionId": "connection_01...",
    "externalIdentity": null
  },
  "lifecycleStatus": "idle",
  "revision": 12,
  "lastEventSequence": 248,
  "budget": {
    "tokensRemaining": 50000,
    "costRemaining": null,
    "deadline": null
  },
  "createdAt": "2026-09-01T10:00:00.000Z",
  "updatedAt": "2026-09-01T12:00:00.000Z"
}
```

Session lifecycle uses `lifecycleStatus`. Provider remote state, when applicable, stays inside `executor.externalIdentity` and does not overwrite Maia status.

### Live Session timeline

`maia observe session <id> --json` returns a bounded snapshot:

```json
{
  "schemaVersion": "maia.cli.v1",
  "operationId": "observe.session",
  "requestId": "request_01...",
  "ok": true,
  "data": {
    "session": {
      "agentSessionId": "session_01...",
      "lifecycleStatus": "running",
      "revision": 13
    },
    "activation": {
      "activationId": "activation_01...",
      "state": "running",
      "reservationId": "reservation_01..."
    },
    "attempt": {
      "attemptId": "attempt_01...",
      "number": 1,
      "nodeId": "node_01...",
      "workerId": "worker_01...",
      "assignmentEpoch": 4,
      "lastHeartbeatAt": "2026-09-01T12:00:04.000Z"
    },
    "timeline": [
      {
        "kind": "message.accepted",
        "eventId": "event_01...",
        "messageId": "message_01...",
        "ownerSequence": 249,
        "correlationId": "correlation_01...",
        "occurredAt": "2026-09-01T12:00:00.000Z"
      },
      {
        "kind": "tool.completed",
        "eventId": "event_02...",
        "toolCallId": "tool-call_01...",
        "operationId": "workspace.file.read",
        "effectId": null,
        "receiptId": null,
        "durationMs": 18,
        "ownerSequence": 250,
        "occurredAt": "2026-09-01T12:00:01.000Z"
      }
    ],
    "evidenceWatermark": {
      "eventSequence": 250,
      "jsonlProjectedSequence": 250,
      "lagRecords": 0,
      "state": "live"
    },
    "coverage": {
      "requiredEdges": 8,
      "observedEdges": 8,
      "missing": []
    }
  },
  "meta": {
    "generatedAt": "2026-09-01T12:00:05.000Z",
    "surface": "cli",
    "pagination": null,
    "warnings": []
  },
  "receipt": null,
  "error": null
}
```

Content privileges may add redacted text previews or artifact references. The
base timeline always exposes lifecycle and correlation evidence, so a renderer
can diagnose a stuck turn without reading private content.

### Routine summary

```json
{
  "routineRef": "project:project_01.../morning-triage",
  "projectId": "project_01...",
  "enabled": true,
  "trigger": {
    "kind": "cron",
    "expression": "0 8 * * 1-5",
    "timezone": "Europe/Paris"
  },
  "action": { "mode": "wake", "agentSessionId": "session_01..." },
  "nextTickAt": "2026-09-02T06:00:00.000Z",
  "revision": 3
}
```

The instruction body is available only from exact `routine.show` with appropriate authority and redaction; list output does not repeat it.

### Evaluation summary

```json
{
  "evaluationId": "eval_01...",
  "projectId": "project_01...",
  "subject": {
    "kind": "agent",
    "ref": "project:project_01.../reviewer",
    "revision": 2
  },
  "lifecycleStatus": "completed",
  "traceQueryDigest": "sha256:...",
  "asOfSequence": 10000,
  "sampling": {
    "algorithm": "stable-hash",
    "seed": 42,
    "selectedEvidenceDigest": "sha256:..."
  },
  "rubricDigest": "sha256:...",
  "traceSchemaDigest": "sha256:...",
  "redactionPolicyDigest": "sha256:...",
  "evaluatorTemplateDigest": "sha256:...",
  "evaluator": {
    "connectionId": "connection_01...",
    "modelId": "provider/model"
  },
  "metrics": { "cases": 24, "passed": 21, "failed": 3 },
  "scores": [{ "dimension": "correctness", "score": 0.88, "confidence": 0.76 }],
  "evidenceRefs": ["trace://project_01.../session_01.../248"],
  "proposalIds": ["proposal_01..."],
  "resultDigest": "sha256:...",
  "completedAt": "2026-09-01T12:00:00.000Z"
}
```

Evaluation output contains evidence references and redacted scores, never hidden reasoning or copied unrestricted transcript content.

### Doctor diagnostic

```json
{
  "code": "CONTEXT_DUPLICATE_INSTRUCTION",
  "fingerprint": "sha256:...",
  "severity": "warning",
  "blockActivation": false,
  "configSnapshotDigest": "sha256:...",
  "subject": { "kind": "skill", "ref": "project:project_01.../review" },
  "message": "The Skill repeats a repository constraint already present in AGENTS.md.",
  "evidence": [
    { "sourceId": "context:root-instructions", "location": "AGENTS.md" },
    {
      "sourceId": "context:skill:project:project_01.../review",
      "location": ".maia/skills/review/SKILL.md"
    }
  ],
  "remediationCategory": "semantic-advisory",
  "recommendation": "Review whether the stable constraint belongs only in AGENTS.md.",
  "autoSafe": false
}
```

## Model-tool envelope

Pi requires content blocks for model consumption. Maia places the canonical result in `details`:

```json
{
  "content": [{ "type": "text", "text": "Session session_01... started." }],
  "details": {
    "schemaVersion": "maia.tool-result.v1",
    "requestId": "req_01...",
    "operationId": "session.start",
    "status": "accepted",
    "data": { "agentSession": {} },
    "meta": { "pagination": null, "warnings": [] },
    "interaction": null,
    "receipt": {},
    "error": null
  }
}
```

`status` is one of `ok`, `accepted`, `running`, `blocked`, or `error`. `error` requires null `data`; `blocked` may carry a typed interaction/approval requirement but no fabricated success.

Canonical `details` is a discriminated union:

```ts
type ToolResultV1 =
  | {
      schemaVersion: "maia.tool-result.v1";
      requestId: string;
      operationId: string;
      status: "ok" | "accepted" | "running";
      data: unknown;
      meta: ToolResultMetaV1;
      interaction: null;
      receipt: ReceiptV1 | null;
      error: null;
    }
  | {
      schemaVersion: "maia.tool-result.v1";
      requestId: string;
      operationId: string;
      status: "blocked";
      data: null;
      meta: ToolResultMetaV1;
      interaction: {
        interactionId: string;
        kind: "confirmation" | "question" | "authority" | "outcome-unknown";
        expiresAt: string | null;
        resumeOperationId: string | null;
      };
      receipt: ReceiptV1 | null;
      error: null;
    }
  | {
      schemaVersion: "maia.tool-result.v1";
      requestId: string;
      operationId: string;
      status: "error";
      data: null;
      meta: ToolResultMetaV1;
      interaction: null;
      receipt: ReceiptV1 | null;
      error: MaiaErrorV1;
    };

interface ToolResultMetaV1 {
  readonly pagination: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  } | null;
  readonly warnings: ReadonlyArray<string>;
}
```

Concrete operation registries replace `unknown` with their canonical output schema. `blocked` never overloads `error` and always names how/if the operation may resume. Tool pagination is owned by `meta.pagination`, matching the CLI envelope; it is never duplicated inside domain `data`.

## Model-tool catalogue: LLM only

Only tools granted by the exact activation are registered. Optional adapters do not appear by default. Tool descriptions are part of model context, so schemas and descriptions are stable within one activation and included in the context-manifest digest.

### Common result and input rules

Every call returns Pi content blocks plus canonical `details: ToolResultV1`. The text block is a bounded model-oriented summary; automation reads `details`. Error and blocked results never encode success in text. Mutations require `idempotencyKey`; CAS mutations also require `expectedRevision` or an exact content digest. All paths are workspace-relative unless the activation explicitly grants an absolute root.

Limits below are protocol hard maxima; Agent/Project/operator policy may lower them.

### Exact model-tool action registry

This is the normative v1 expansion: one model action maps to exactly one operation. Each row gives complete input fields, success `data`, and the operation contract. `?` means optional; omitted bounds use the common limits stated below. There are no wildcard operation IDs.

Contract abbreviations are exact protocol sets:

- `R` errors: `INVALID_INPUT`, `CAPABILITY_UNAVAILABLE`, `UNAUTHORIZED_SCOPE`, `HARD_LIMIT_EXCEEDED`, `TIMEOUT`, `INTERRUPTED`, `INTEGRITY_FAILURE`, `INTERNAL_ERROR`.
- `C` errors: `R` plus `REVISION_CONFLICT` and `IDEMPOTENCY_CONFLICT`.
- `F` errors: `C` plus `CONTENT_DIGEST_MISMATCH` and `PATH_OUTSIDE_WORKSPACE`.
- `E` errors: `C` plus `EXTERNAL_UNAVAILABLE` and `OUTCOME_UNKNOWN`.
- `X` errors: `R` plus `EXTERNAL_UNAVAILABLE` and `OUTCOME_UNKNOWN` for external reads without idempotency or CAS conflicts.
- `read` has no receipt; `mutation` requires idempotency, emits the named event, and returns a receipt.
- availability is `core`, `execution-profile`, `web-adapter`, `mcp-adapter`, `memory-adapter`, or `maintenance-agent`.
- authorization scope is the exact operation ID plus the activation's Project, Session, workspace grant, and any exact target/Connection ID present in the input; no row permits an omitted cross-Project target or wildcard.
- each row generates closed schemas named `<operation-id>.input.v1` and `<operation-id>.output.v1`; the listed error set, owner, risk, scope, event, receipt policy, and availability are fields of that same registry entry.

| Tool action              | Operation ID                     | Complete input                                                                                                                                                                                                                                        | Success `data`                                                                                | Contract: owner; risk; errors; event; availability                                   |
| ------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `read`                   | `workspace.file.read`            | `path`; `offset?` integer at least 0; `limit?` 1..2000                                                                                                                                                                                                | `path`, `content` or `artifactRef`, `startLine`, `endLine`, `truncated`, `digest`             | workspace; read; R; none; core                                                       |
| `write`                  | `workspace.file.write`           | create mode: `mode=create`, `path`, `content` at most 1 MiB, `idempotencyKey`; replace mode: same plus `mode=replace`, `expectedDigest`                                                                                                               | `path`, `created`, `byteSize`, `priorDigest`, `resultDigest`, `revision`                      | workspace; mutation; F; `workspace.file.written`; core                               |
| `edit`                   | `workspace.file.edit`            | `path`; `edits` 1..128 entries with `oldText`, `newText`, `replaceAll?`; `expectedDigest`; `idempotencyKey`                                                                                                                                           | `path`, `appliedEdits`, `diff`, `firstChangedLine`, `priorDigest`, `resultDigest`, `revision` | workspace; mutation; F; `workspace.file.edited`; core                                |
| `grep`                   | `workspace.search.grep`          | `pattern`; `path?` default `.`; `glob?`; `ignoreCase?`; `literal?`; `context?` 0..20; `limit?` 1..500                                                                                                                                                 | `matches` with path/line/column/preview, `truncated`, `matchLimitReached`                     | workspace; read; R; none; core                                                       |
| `find`                   | `workspace.search.find`          | `pattern`; `path?` default `.`; `limit?` 1..500                                                                                                                                                                                                       | `paths`, `truncated`, `resultLimitReached`                                                    | workspace; read; R; none; core                                                       |
| `ls`                     | `workspace.directory.list`       | `path?` default `.`; `limit?` 1..500; `cursor?` opaque                                                                                                                                                                                                | `entries` with name/path/kind, `truncated`; pagination in `meta`                              | workspace; read; R; none; core                                                       |
| `shell`                  | `execution.shell.run`            | `argv` 1..128 strings; `cwd?`; `timeoutMs?` 1..600000; `maxOutputBytes?` 1024..1048576; `idempotencyKey`                                                                                                                                              | `executionId`, `exitCode`, `signal`, `stdout`, `stderr`, `truncated`, `durationMs`            | execution; mutation; E; `execution.shell.completed`; execution-profile               |
| `process.start`          | `execution.process.start`        | `argv` 1..128 strings; `cwd?`; `name?` at most 120; `timeoutMs?` 1..600000; `maxOutputBytes?` 1024..1048576; `expectedSessionRevision`; `idempotencyKey`                                                                                              | `process` with ID/name/lifecycle/revision/outputCursor                                        | execution; mutation; E; `execution.process.started`; execution-profile               |
| `process.list`           | `execution.process.list`         | `lifecycleStatus?` from starting/running/exited/stopped/failed/outcome-unknown; `limit?` 1..100; `cursor?` opaque                                                                                                                                     | `processes`; pagination in `meta`                                                             | execution; read; R; none; execution-profile                                          |
| `process.output`         | `execution.process.output`       | `processId`; `afterCursor?` opaque; `limit?` 1..200 chunks; `maxBytes?` 1024..1048576                                                                                                                                                                 | `processId`, `chunks`, `nextOutputCursor`, `truncated`, `revision`                            | execution; read; R; none; execution-profile                                          |
| `process.write`          | `execution.process.write`        | `processId`; `input` at most 64 KiB; `end?`; `expectedRevision`; `idempotencyKey`                                                                                                                                                                     | `processId`, `acceptedBytes`, `inputClosed`, `revision`                                       | execution; mutation; E; `execution.process.input-written`; execution-profile         |
| `process.stop`           | `execution.process.stop`         | `processId`; `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                     | `processId`, `lifecycleStatus`, `revision`                                                    | execution; mutation; E; `execution.process.stop-requested`; execution-profile        |
| `process.clear`          | `execution.process.clear`        | `processId`; `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                     | `processId`, `clearedThroughCursor`, `revision`                                               | execution; mutation; C; `execution.process.output-cleared`; execution-profile        |
| `task.create`            | `session.task.create`            | `subject` at most 240; `description?` at most 4096; `activeForm?` at most 160; `expectedLedgerRevision`; `idempotencyKey`                                                                                                                             | `task`, `ledgerRevision`                                                                      | Session work; mutation; C; `session.task.created`; core                              |
| `task.list`              | `session.task.list`              | `lifecycleStatus?`; `includeArchived?`; `limit?` 1..100; `cursor?` opaque                                                                                                                                                                             | `agentSessionId`, `tasks`, `ledgerRevision`; pagination in `meta`                             | Session work; read; R; none; core                                                    |
| `task.get`               | `session.task.get`               | `taskId`                                                                                                                                                                                                                                              | `task`, `ledgerRevision`                                                                      | Session work; read; R; none; core                                                    |
| `task.update`            | `session.task.update`            | `taskId`; one or more of `subject?`, `description?`, `activeForm?`, `lifecycleStatus?` from pending/in-progress/blocked/completed/cancelled; `expectedRevision`; `expectedLedgerRevision`; `idempotencyKey`                                           | `task`, `ledgerRevision`                                                                      | Session work; mutation; C; `session.task.updated`; core                              |
| `task.archive_completed` | `session.task.archive-completed` | `expectedLedgerRevision`; `idempotencyKey`                                                                                                                                                                                                            | `archivedTaskIds`, `ledgerRevision`                                                           | Session work; mutation; C; `session.tasks.archived`; core                            |
| `goal.show`              | `session.goal.show`              | no fields                                                                                                                                                                                                                                             | `goal` or `lifecycleStatus=none`                                                              | Session goal; read; R; none; core                                                    |
| `goal.rewrite`           | `session.goal.rewrite`           | `objective` at most 2048; `next?` at most 1024; `success?` up to 16 strings; `constraints?` up to 16 strings; `expectedRevision` number or null; `idempotencyKey`                                                                                     | `goal`                                                                                        | Session goal; mutation; C; `session.goal.rewritten`; core                            |
| `goal.update`            | `session.goal.update`            | one or more of `objective?`, `next?`, `success?`, `constraints?`; `expectedRevision`; `idempotencyKey`                                                                                                                                                | `goal`                                                                                        | Session goal; mutation; C; `session.goal.updated`; core                              |
| `goal.verify`            | `session.goal.verify`            | `evidenceRefs` 1..32 strings; `expectedRevision`; `idempotencyKey`                                                                                                                                                                                    | `goal`, `verification`                                                                        | Session goal; mutation; C; `session.goal.verified`; core                             |
| `goal.pause`             | `session.goal.pause`             | `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                                  | `goal`                                                                                        | Session goal; mutation; C; `session.goal.paused`; core                               |
| `goal.resume`            | `session.goal.resume`            | `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                                  | `goal`                                                                                        | Session goal; mutation; C; `session.goal.resumed`; core                              |
| `goal.done`              | `session.goal.done`              | `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                                  | `goal`                                                                                        | Session goal; mutation; C; `session.goal.completed`; core                            |
| `goal.abandon`           | `session.goal.abandon`           | `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                                  | `goal`                                                                                        | Session goal; mutation; C; `session.goal.abandoned`; core                            |
| `agent.start`            | `session.start`                  | `agentRef`; `instruction` at most 16 KiB; `expectedParentRevision`; `expectedTreeRevision`; narrowing `limits?` with `maxWallTimeMs` 1..1800000, `maxTokens` 1..1000000, `maxOutputBytes` 1024..1048576; exact `resultContractRef?`; `idempotencyKey` | `agentSession`                                                                                | Session; mutation; E; `session.created`; core                                        |
| `agent.list`             | `session.list`                   | `relation?` one of child/parent/peer; `lifecycleStatus?`; `limit?` 1..100; `cursor?` opaque                                                                                                                                                           | `agentSessions`; pagination in `meta`                                                         | Session; read; R; none; core                                                         |
| `agent.inspect`          | `session.show`                   | `agentSessionId`                                                                                                                                                                                                                                      | `agentSession`                                                                                | Session; read; R; none; core                                                         |
| `agent.send`             | `session.send`                   | `agentSessionId`; `behavior` one of `ask_question`, `assign_work`, `reply`, or `report_progress`; `threadId?`; `replyTo?`; `message` at most 16 KiB; `expectedRevision`; `idempotencyKey`                                                             | `messageId`, `agentSessionId`, `acceptedRevision`, `wakeDisposition`                          | Session; mutation; E; `session.message.accepted`; core                               |
| `agent.wait`             | `session.wait`                   | `agentSessionIds` 1..8; `afterRevisions?` exact ID-to-revision map; `timeoutMs?` 0..120000                                                                                                                                                            | `changed`, `timedOut`, `observedAt`                                                           | Session; read; R; none; core                                                         |
| `agent.stop`             | `session.stop`                   | `agentSessionId`; `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                | `agentSessionId`, `lifecycleStatus`, `revision`                                               | Session; mutation; E; `session.stop-requested`; core                                 |
| `interaction.ask`        | `interaction.create`             | `kind` one of question/selection; `subject` at most 240; `body` at most 4096; `options?` 2..8 entries with stable ID/label; `answerSchemaRef?`; `expiresAt?`; `expectedSessionRevision`; `idempotencyKey`                                             | blocked result with `interaction`                                                             | interaction; mutation; C; `interaction.created`; core                                |
| `interaction.status`     | `interaction.show`               | `interactionId`                                                                                                                                                                                                                                       | `interaction` without secret proof                                                            | interaction; read; R; none; core                                                     |
| `interaction.respond`    | `interaction.respond`            | `interactionId`; typed `answer`; `wakeDisposition` one of resume-waiting-session/record-only; `expectedRevision`; `idempotencyKey`                                                                                                                    | `interaction`, `responseDigest`, `wakeDisposition`                                            | interaction; mutation; C; `interaction.answered`; core                               |
| `interaction.cancel`     | `interaction.cancel`             | `interactionId`; `expectedRevision`; `idempotencyKey`                                                                                                                                                                                                 | `interactionId`, `lifecycleStatus`, `revision`                                                | interaction; mutation; C; `interaction.cancelled`; core                              |
| `context.inspect`        | `context.inspect`                | `pathScope?`                                                                                                                                                                                                                                          | `contextManifest`                                                                             | context compiler; read; R; none; core                                                |
| `context.lint`           | `context.lint`                   | `pathScope?`                                                                                                                                                                                                                                          | `diagnostics`, `valid`, `contextManifestDigest`                                               | context compiler; read; R; none; core                                                |
| `context.explain`        | `context.explain`                | `sourceId`                                                                                                                                                                                                                                            | `source` metadata, measurements, disposition                                                  | context compiler; read; R; none; core                                                |
| `context.usage`          | `context.usage`                  | no fields                                                                                                                                                                                                                                             | `contextManifestDigest`, `bytes`, `estimatedTokens`, `hardLimitBytes`, `sources`              | context compiler; read; R; none; core                                                |
| `skill.list`             | `skill.list`                     | `eligibleOnly?` true; `limit?` 1..100; `cursor?` opaque                                                                                                                                                                                               | Skill metadata only; pagination in `meta`                                                     | Skill loader; read; R; none; core                                                    |
| `skill.load`             | `skill.load`                     | `skillRef`; `pathScope?`; `expectedActivationRevision`; `idempotencyKey`                                                                                                                                                                              | `skillRef`, `digest`, `byteSize`, `loadDisposition`, `activationRevision`                     | Skill loader; mutation; C; `context.skill-selected`; core                            |
| `skill.status`           | `skill.status`                   | `skillRef`                                                                                                                                                                                                                                            | Skill metadata, eligibility, digest, measurements                                             | Skill loader; read; R; none; core                                                    |
| `web_search`             | `integration.web.search`         | `queries` 1..4; `mode?` one of search/answer; `limitPerQuery?` 1..10; `allowedDomains?`; `blockedDomains?`; `publishedAfter?`; `publishedBefore?`                                                                                                     | `results`, `responseId`, `truncated`, `citations`                                             | web adapter; external read; X; `integration.web.observed`; web-adapter               |
| `web_fetch`              | `integration.web.fetch`          | `urls` 1..10; `responseId?`; `resultIndexes?`; `maxBytesPerDocument?` 1024..262144                                                                                                                                                                    | `documents` with URL/title/content-or-artifact/digest/truncated, `citations`                  | web adapter; external read; X; `integration.web.observed`; web-adapter               |
| `mcp.status`             | `integration.mcp.status`         | no fields                                                                                                                                                                                                                                             | bounded server statuses                                                                       | MCP adapter; read; R; none; mcp-adapter                                              |
| `mcp.search`             | `integration.mcp.search`         | `query`; `serverIds?`; `limit?` 1..50                                                                                                                                                                                                                 | bounded server/tool matches                                                                   | MCP adapter; read; R; none; mcp-adapter                                              |
| `mcp.describe`           | `integration.mcp.describe`       | `serverId`; `toolName`                                                                                                                                                                                                                                | safe metadata, `serverRevision`, `toolSchemaDigest`, `riskPolicyDigest`, exact call variant   | MCP adapter; read; R; none; mcp-adapter                                              |
| `mcp.call_read`          | `integration.mcp.call.read`      | `serverId`; `toolName`; `arguments` JSON object at most 64 KiB and depth 16; `serverRevision`; `toolSchemaDigest`; `riskPolicyDigest`                                                                                                                 | `serverId`, `toolName`, classified bounded `result`, pinned digests                           | MCP adapter; external read; X; `integration.mcp.read-completed`; mcp-adapter         |
| `mcp.call_mutation`      | `integration.mcp.call.mutation`  | `serverId`; `toolName`; `arguments` JSON object at most 64 KiB and depth 16; `expectedServerRevision`; `toolSchemaDigest`; `riskPolicyDigest`; `idempotencyKey`                                                                                       | blocked preview, then classified bounded `result` with pinned digests                         | MCP adapter; mutation; E; `integration.mcp.mutation-completed`; mcp-adapter          |
| `memory.list`            | `memory.list`                    | `scope` one of current-session/current-project/project; `projectId?`; `limit?` 1..100; `cursor?` opaque                                                                                                                                               | `memories`, `truncated`; pagination in `meta`                                                 | memory; read; R; none; memory-adapter                                                |
| `memory.search`          | `memory.search`                  | `scope`; `projectId?`; `query` at most 4096; `roles?` from user/assistant/tool/system-summary; `tags?` up to 16 strings of 64 chars; `limit?` 1..20; `cursor?` opaque                                                                                 | `memories`, `truncated`; pagination in `meta`                                                 | memory; read; R; none; memory-adapter                                                |
| `memory.get`             | `memory.get`                     | `memoryRef`                                                                                                                                                                                                                                           | `memory` with exact scope, classification, provenance and bounded content                     | memory; read; R; none; memory-adapter                                                |
| `maintenance.doctor`     | `doctor.check`                   | `snapshotDigest`; `scope` one of project/agent/routine/context                                                                                                                                                                                        | `valid`, `diagnostics`, `snapshotDigest`                                                      | maintenance; privileged read; R; none; maintenance-agent                             |
| `maintenance.trace`      | `trace.query`                    | `filters` with `projectId`, optional agent/session/routine IDs, time range and classification; `limit?` 1..100; `cursor?` opaque                                                                                                                      | redacted `records`; pagination in `meta`                                                      | maintenance; privileged read; R; none; maintenance-agent                             |
| `maintenance.evaluation` | `eval.list`                      | `subjectId`; `limit?` 1..100; `cursor?` opaque                                                                                                                                                                                                        | `evaluations`; pagination in `meta`                                                           | maintenance; privileged read; R; none; maintenance-agent                             |
| `maintenance.propose`    | `maintenance.proposal.create`    | `kind`; `rationale` at most 4096; `suggestedChanges` 1..32 non-executable records; `evidenceRefs` 1..64; `idempotencyKey`                                                                                                                             | `proposal`                                                                                    | maintenance; proposal mutation; C; `maintenance.proposal.created`; maintenance-agent |

`goal.rewrite.expectedRevision` is `null` only when no current goal exists; otherwise it must equal the current revision. `agent.start` implicitly uses the calling Session as parent and cannot override workspace, Connection, model, or authority. Limits may only narrow the resolved Agent policy, and `resultContractRef` must resolve to a protocol-registered, namespaced output schema. `interaction.respond` is available to authenticated human/client surfaces and delegated Agents granted that exact operation; a voice model is never granted it.

`mcp.describe` resolves one immutable call variant from operator policy plus fresh capability evidence. Both call variants reject server revision, schema digest, or risk-policy digest drift. `mcp.call_mutation` first returns a blocked `operation.preview`; only an authenticated human/client may call `confirmation.consume`, which revalidates the pinned values and executes the exact normalized arguments under the original idempotency key. The model never receives confirmation proof. A server/tool without a trusted static risk annotation is unavailable rather than downgraded to read.

`shell` uses argv, not an interpolated shell program. A separately reviewed privileged profile may expose shell-string semantics, but that is a different capability and is absent in v1. `process` is Session-owned background execution, not a durable service. `task` is a small planning ledger without dependencies, not a child Agent or scheduler. Long work is delegated with `agent.start`.

Local mode implements the same operation/result schemas in process and stores a local receipt ledger for mutations. It has no direct-mutation escape hatch. Paths use canonicalization and symlink containment. Output caps and deadlines are mandatory. Project instructions and Skills cannot register or grant tools. Cursor/external Sessions do not claim to expose this native inventory.

### One JSON example per tool

The following compact objects are field-complete illustrative `details` values for one successful or blocked action of every model tool. Opaque identifier literals are shortened for readability; generated conformance fixtures use full schema-valid identifiers. Pi `content` contains only a short matching text summary.

```jsonl
{"schemaVersion":"maia.tool-result.v1","requestId":"req_read","operationId":"workspace.file.read","status":"ok","data":{"path":"src/a.ts","content":"export const a = 1;\n","startLine":1,"endLine":1,"truncated":false,"digest":"sha256:read"},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_write","operationId":"workspace.file.write","status":"ok","data":{"path":"src/new.ts","created":true,"byteSize":20,"priorDigest":null,"resultDigest":"sha256:write","revision":1},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_write","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_edit","operationId":"workspace.file.edit","status":"ok","data":{"path":"src/a.ts","appliedEdits":1,"diff":"@@ -1 +1 @@","firstChangedLine":1,"priorDigest":"sha256:old","resultDigest":"sha256:new","revision":2},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_edit","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_grep","operationId":"workspace.search.grep","status":"ok","data":{"matches":[{"path":"src/a.ts","line":1,"column":14,"preview":"export const a = 1;"}],"truncated":false,"matchLimitReached":false},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_find","operationId":"workspace.search.find","status":"ok","data":{"paths":["src/a.ts"],"truncated":false,"resultLimitReached":false},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_ls","operationId":"workspace.directory.list","status":"ok","data":{"entries":[{"name":"a.ts","path":"src/a.ts","kind":"file"}],"truncated":false},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_shell","operationId":"execution.shell.run","status":"ok","data":{"executionId":"exec_01","exitCode":0,"signal":null,"stdout":"ok\n","stderr":"","truncated":false,"durationMs":42},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_shell","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_process","operationId":"execution.process.start","status":"accepted","data":{"process":{"processId":"proc_01","name":"dev","lifecycleStatus":"running","revision":1,"outputCursor":"pc_0"}},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_process","outcome":"accepted"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_task","operationId":"session.task.create","status":"ok","data":{"task":{"taskId":"task_01","agentSessionId":"session_01","subject":"Verify docs","lifecycleStatus":"pending","revision":1},"ledgerRevision":1},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_task","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_goal","operationId":"session.goal.rewrite","status":"ok","data":{"goal":{"objective":"Ship Maia Agent contracts","next":"Implement protocol schemas","success":["Contract tests pass"],"constraints":[],"lifecycleStatus":"active","verification":"not-run","revision":1}},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_goal","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_agent","operationId":"session.start","status":"accepted","data":{"agentSession":{"agentSessionId":"session_child","agentRef":"project:project_01/reviewer","projectId":"project_01","parentSessionId":"session_parent","lifecycleStatus":"queued","revision":1}},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_agent","outcome":"accepted"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_interaction","operationId":"interaction.create","status":"blocked","data":null,"meta":{"pagination":null,"warnings":[]},"interaction":{"interactionId":"interaction_01","kind":"question","expiresAt":null,"resumeOperationId":"interaction.respond"},"receipt":{"receiptId":"receipt_interaction","outcome":"accepted"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_context","operationId":"context.usage","status":"ok","data":{"contextManifestDigest":"sha256:ctx","bytes":18240,"estimatedTokens":4560,"hardLimitBytes":65536,"sources":4},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_skill","operationId":"skill.load","status":"ok","data":{"skillRef":"project:project_01/review","digest":"sha256:skill","byteSize":4096,"loadDisposition":"next-context-compilation","activationRevision":4},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_skill","outcome":"completed"},"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_web_search","operationId":"integration.web.search","status":"ok","data":{"results":[{"title":"Primary source","url":"https://example.test/docs","snippet":"Bounded untrusted result"}],"responseId":"web_01","truncated":false,"citations":["https://example.test/docs"]},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_web_fetch","operationId":"integration.web.fetch","status":"ok","data":{"documents":[{"url":"https://example.test/docs","title":"Primary source","content":"Bounded untrusted content","digest":"sha256:web","truncated":false}],"citations":["https://example.test/docs"]},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_mcp","operationId":"integration.mcp.call.read","status":"ok","data":{"serverId":"mcp_docs","toolName":"lookup","serverRevision":4,"toolSchemaDigest":"sha256:mcp-schema","riskPolicyDigest":"sha256:mcp-risk","result":{"classification":"untrusted-external-data","content":[{"type":"text","text":"bounded result"}]}},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_memory","operationId":"memory.search","status":"ok","data":{"memories":[{"memoryRef":"memory://project_01/m_01","scope":"current-project","summary":"Prior verified decision","provenanceDigest":"sha256:memory"}],"truncated":false},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":null,"error":null}
{"schemaVersion":"maia.tool-result.v1","requestId":"req_maintenance","operationId":"maintenance.proposal.create","status":"ok","data":{"proposal":{"proposalId":"proposal_01","kind":"context-reduction","lifecycleStatus":"proposed","evidenceRefs":["doctor://diag_01"],"autoSafe":false,"revision":1}},"meta":{"pagination":null,"warnings":[]},"interaction":null,"receipt":{"receiptId":"receipt_maintenance","outcome":"completed"},"error":null}
```

### Error example and required error families

```json
{
  "schemaVersion": "maia.tool-result.v1",
  "requestId": "req_edit_conflict",
  "operationId": "workspace.file.edit",
  "status": "error",
  "data": null,
  "meta": { "pagination": null, "warnings": [] },
  "interaction": null,
  "receipt": null,
  "error": {
    "code": "CONTENT_DIGEST_MISMATCH",
    "message": "The file changed after the edit was prepared.",
    "retryable": false,
    "details": {
      "path": "src/a.ts",
      "expectedDigest": "sha256:old",
      "observedDigest": "sha256:new"
    }
  }
}
```

Every tool declares typed families for invalid input, unavailable capability, unauthorized scope, content/revision conflict, hard limit, timeout/interruption, external unavailable, outcome unknown, integrity failure, and internal failure. Provider/MCP/web raw error bodies are never serialized.

## Voice tool surface

The realtime voice model receives one bounded action-routed tool. The table below
is the existing Administrator-scoped target sketch, not proof of implemented
portfolio voice. R7 must compatibly generalize `ask` to an exact authorized
Session binding for global, Workspace/Project coordinator, worker and ordinary
Sessions, with a shared client-turn identity across typed send and voice
finalization. Freeze the protocol schema, version/compatibility policy and
surface parity before changing runtime exposure; non-Maia targets remain blocked
under this Administrator-only sketch. Bind principal/owner and exact target on
Node, not through `projectHint` or a model-selected Session ID. Text is the default composer and uses the same
underlying send/control operations without requiring the realtime tool.

| Action    | Input                                                                                                                                     | Canonical result                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ask`     | `administratorSessionId`, `expectedRevision`, `utterance`, `voiceSessionId`, `conversationTurnId`; command ID derives from voice/turn IDs | `session.send` followed by bounded `session.wait`/events projection                                       |
| `status`  | `scope` is one of `swarm`, `project`, or `session`; exact target ID required outside Swarm scope                                          | matching read-only status operation data                                                                  |
| `preview` | `operationId`, normalized candidate input                                                                                                 | preview digest, expiry, exact targets, risk, confirmation requirement                                     |
| `confirm` | `previewId`, `voiceSessionId`, `conversationTurnId`                                                                                       | `confirmation-required` interaction shown by the authenticated client; the model cannot consume the token |

The authenticated client, not the voice model, calls `confirmation.consume` with
its one-time device-bound proof. Speech can request the ceremony but cannot
satisfy it. The model never receives raw credentials or a generic executor.
Complex objectives may be addressed to an authorized global or Project
coordinator; direct messages to a worker must not be forced through that hop.
Switching text/voice retains Session identity, history and target-bound drafts.
Starting no voice capability must leave all admitted text/CLI controls usable.
PF-18/DF-18 in the portfolio acceptance docs cover every Session kind and
late callbacks, duplicate sends, privacy and fallback.

## Overlap audit

`maia contract check --json` fails when any of these conditions exist:

- duplicate CLI usage or tool name in one activation;
- one command verb or tool action maps to zero or multiple operation IDs;
- one operation declares multiple durable owners;
- an output field has conflicting schemas across surfaces;
- a list DTO embeds another aggregate's full mutable state;
- a command returns credential or secret-class fields;
- `data`, `meta`, `receipt`, or `error` duplicate ownership;
- mutation lacks risk/authority/idempotency/receipt declarations;
- a paginated operation lacks a bound or cursor schema;
- a model/voice tool exposes an operation not granted to that activation.

Reserved semantic fields:

| Field                     | Sole meaning                                 |
| ------------------------- | -------------------------------------------- |
| `lifecycleStatus`         | domain aggregate lifecycle                   |
| `health` / `degraded`     | component health observation                 |
| `availability`            | provider/model/executor capacity observation |
| `revision`                | compare-and-set revision of one aggregate    |
| `eventSequence`           | ordered event position                       |
| `observedAt`              | time an external projection was observed     |
| `createdAt` / `updatedAt` | persisted aggregate timestamps               |
| `nextCursor`              | opaque pagination continuation               |

Generic ambiguous fields such as top-level `id`, `state`, `status`, `timestamp`, and `cursor` are disallowed in new canonical DTOs. Use the domain-specific names above.

Example check result:

```json
{
  "schemaVersion": "maia.cli.v1",
  "operationId": "contract.check",
  "requestId": "req_01...",
  "ok": true,
  "data": {
    "registryDigest": "sha256:...",
    "valid": true,
    "diagnostics": [],
    "counts": {
      "operations": 96,
      "cliUsages": 74,
      "modelTools": 19,
      "voiceTools": 1,
      "errors": 0
    }
  },
  "meta": {
    "generatedAt": "2026-09-01T12:00:00.000Z",
    "surface": "cli",
    "pagination": null,
    "warnings": []
  },
  "receipt": null,
  "error": null
}
```

Counts in this example are illustrative until generated; they are not implementation claims.

## Agent Codex and Pi Config capability disposition

This is the single feature/action disposition owner for the user's requested
Pi-to-Maia replacement, not a legacy runtime surface or second plugin framework.
The [R11 migration procedure](../maia-agent/pi-harness-migration.md) defines
inventory, provenance, qualification and reversible cutover. Every required
source workflow must have a verified Maia equivalent or an explicit user-accepted
deviation before claiming full replacement. Unsupported legacy authority remains
denied; a rejection code is not behavioral parity. Legacy names do not become
Maia operation IDs.

AG0 must build and mechanically check one migration record per observed source
action, including command-only, tool-only, flags, shortcuts and background hooks,
even when this human table groups an extension. This is a required artifact, not
a claim that a complete generated migration registry already exists. Each record is closed as `{sourceExtension, sourceAction, disposition, targetOperationId?, rejectionCode?, replacement?}`. Exactly one of `targetOperationId` or `rejectionCode` is required. Stable rejection codes include `MAIA_WORKFLOW_DSL_UNSUPPORTED`, `MAIA_TASK_GRAPH_UNSUPPORTED`, `MAIA_AMBIENT_CONFIG_MUTATION_UNSUPPORTED`, `MAIA_AUTOMATIC_MEMORY_INJECTION_UNSUPPORTED`, and `MAIA_EXTERNAL_EXECUTOR_GUARANTEE_UNAVAILABLE`; `contract.check` fails on an unmapped source action.

| Source extension/surface                                                                                   | Target Maia disposition                                                                                                                                                                                                                                                    | Required proof                                                                                               |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Pi built-ins `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`                                         | wrap `read/edit/write/grep/find/ls`; replace `bash` with bounded argv `shell` and execution profile                                                                                                                                                                        | exact input/result contract, containment, mutation receipts, output limits                                   |
| `pi-safety`                                                                                                | typed `ToolAuthorization` and execution/workspace policy outside prompts                                                                                                                                                                                                   | destructive/escape adversarial tests                                                                         |
| `pi-tasks` (`task`, legacy `TaskCreate/List/Get/Update/Batch/Output/Stop/Execute`, `/tasks`, `/plan-gate`) | native Session-local `task`; Agent execution becomes `agent.start`; approvals become interactions/operation preview; no hub, graph, or Task scheduler                                                                                                                      | work-ledger recovery, CAS, lifecycle, and source-action migration diagnostics                                |
| `pi-goal` and `/goal`                                                                                      | native one-goal-per-Session `goal` tool and `/goal`; command-only raw/clear are rejected in favor of rewrite/terminal transitions                                                                                                                                          | lifecycle, revision, evidence and terminal-state tests                                                       |
| `pi-daemon`, `shell`, `process`, `/daemon`, `/ps*`                                                         | bounded `shell` and Session `process`; reboot-durable service supervision belongs to Node operator operations, not Agent tool                                                                                                                                              | profile enforcement, process-tree cleanup, crash/restart service tests                                       |
| `pi-subagents`, `/agents`, `emit_result`                                                                   | one `agent` router creating normal Maia Agent Sessions; `send` replaces steer; result schema is an optional exact Session contract                                                                                                                                         | recursion/budget/lineage, structured result, cancellation, worktree-policy tests                             |
| `pi-rpc` `rpc_session`                                                                                     | replaced by the versioned out-of-process Maia Agent worker and public `session.*`                                                                                                                                                                                          | request replay/conflict, interrupt, crash and cutover tests                                                  |
| `pi-session-links` `session_message`                                                                       | durable `session.send`, inbox, events, thread/reply/behavior fields and A2A identity mapping                                                                                                                                                                               | idempotent delivery, recipient policy, outcome-unknown tests                                                 |
| `pi-context` usage/consumption/status/restore/history/doctor/prune commands                                | `context.inspect`, `context.lint`, `context.explain`, and `context.usage` over exact Node history; ambient archive restore/prune is rejected until an explicit retention operation exists                                                                                  | manifest accounting, budget, compaction, and retention tests                                                 |
| `pi-config` list/get/describe/sources/set/unset/edit/reload commands                                       | outer CLI `config list`, `config get`, `config explain`, `config sources`, `config validate`, and `config admit`; edits create candidates and `/reload` only previews one                                                                                                  | closed schemas, no hidden deep grant, admission/CAS tests                                                    |
| `pi-memory` recall list/search/get/list-projects and `/memory`                                             | optional read-only `memory.list`, `memory.search`, and `memory.get`; ambient history injection remains rejected. R4 separately specifies Node-owned scoped automatic learning and bounded retrieval under an admitted policy, not a blanket prohibition on learned context | scope/export authorization, bounded manifests, no ambient loading; PF-06/DF-06 for the planned learning path |
| `pi-mcp` status/search/describe/connect/call/doctor/history/reload/config mutations and `/mcp`             | Agent gets only allowlisted status/search/describe/call; server configuration/lifecycle belongs to outer operator CLI/Node                                                                                                                                                 | tool annotation risk, secret redaction, reconnect and malicious-result tests                                 |
| `pi-search`                                                                                                | direct `find` and `grep` target tools with hard bounds                                                                                                                                                                                                                     | rg/fd absence fallback, truncation and path tests                                                            |
| `pi-exa` `/web-search`, `web_search`, `web_fetch`                                                          | provider-neutral optional `web_search` and `web_fetch`; source answer/context/similar modes collapse into bounded search/fetch policy                                                                                                                                      | domain/date/URL policy, citation, injection and provider conformance tests                                   |
| `pi-cursor` `/cursor` start/inspect/list/follow-up/cancel/env-check                                        | external Cursor Agent Sessions through Providers/Swarm; follow-up -> `session.send`, cancel -> `session.stop`; local Cursor runtime is rejected                                                                                                                            | capability evidence, remote-ID reconciliation, no duplicate dispatch                                         |
| `pi-crons`, `pi-routines`, `/crons`, `/loop`, `/routine`                                                   | Swarm Routines with manual/cron start-or-wake; no looping model process or workflow graph                                                                                                                                                                                  | tick uniqueness, DST, downtime catch-up, queue tests                                                         |
| `pi-a2a` `/a2a`                                                                                            | Node A2A v1 ingress/egress plus Swarm admission; never internal lease/task truth                                                                                                                                                                                           | identity mapping, tenant authorization, artifact/update tests                                                |
| `pi-interactions` `/inbox`                                                                                 | protocol interactions plus Session inbox; questions are distinct from confirmation proof                                                                                                                                                                                   | replay, expiry, actor/device binding tests                                                                   |
| `pi-events` `/events`                                                                                      | Node ordered events and `observe`/`session events` streams; `monitor` is only a deprecated alias                                                                                                                                                                           | cursor gap/backpressure/reconnect tests                                                                      |
| `pi-factory`, `pi-fleet`, dynamic factory tools, `/factory`, `/fleet`                                      | replaced by Project teams, Agent Sessions, Routines, queues, capacity, messages, receipts; no public Factory/Fleet noun                                                                                                                                                    | source-command deprecation map, admission/fairness/effect tests                                              |
| `pi-workflows`, workflow eval, `/workflow(s)`                                                              | no workflow DSL; Sessions/Routines/interactions/evaluations cover the primitives                                                                                                                                                                                           | prove no graph/run state is needed in each vertical slice; explicit unsupported diagnostic                   |
| `pi-codex-pool`, `/codex`                                                                                  | named Connections; explicit selection or an explicit recorded `connectionPool` rotating only at Session admission from vendor limit signals; no private usage endpoints                                                                                                    | multi-account isolation, refresh lease, logout race, pool rotation/limit/cross-Workspace denial tests        |
| `pi-vercel-policy`                                                                                         | Model Provider policy and Vercel Gateway adapter; no provider-specific Agent command root                                                                                                                                                                                  | capability evidence, payload/redaction and fallback tests                                                    |
| `pi-model-policy`                                                                                          | typed Connection/model selection order and explicit fallback policy                                                                                                                                                                                                        | pre-dispatch/no-output/outcome-unknown conformance                                                           |
| `pi-prompt`, prompt router/enhancer, `pi-prompt-conformance`                                               | optional client helper plus deterministic context/Doctor/contract tests; never required for kernel correctness                                                                                                                                                             | no hidden prompt source, snapshot digest tests                                                               |
| `pi-custom-compactor`                                                                                      | bounded context compiler and protocol-owned compaction record                                                                                                                                                                                                              | deterministic retained range, injection framing, token/byte evidence                                         |
| `pi-rlm` `exec`                                                                                            | rejected until a real sandbox, authority, package, resource and receipt design exists                                                                                                                                                                                      | unsupported-capability test                                                                                  |
| `pi-projects`, `/projects`                                                                                 | canonical `project.*` operations in Swarm/Node                                                                                                                                                                                                                             | exact root/snapshot/admission tests                                                                          |
| `pi-cd` `/cd`                                                                                              | no mutable ambient model cwd; workspace/path scope is explicit per activation/tool call                                                                                                                                                                                    | cwd confusion and containment tests                                                                          |
| `pi-session-chrome`, scratch/title extensions                                                              | Session metadata and exact workspace state; UI rendering remains replaceable                                                                                                                                                                                               | no authority in title/status projections                                                                     |
| `pi-terminal-ui`, `/dashboard`                                                                             | old UI deliberately not ported; a minimal replaceable `PiTuiRenderer` is rebuilt over SDK Session events                                                                                                                                                                   | no runtime dependency on old UI; renderer parity fixture                                                     |
| `pi-telemetry`                                                                                             | Node redacted events/traces/evaluation evidence                                                                                                                                                                                                                            | schema, consent, retention and secret-scan tests                                                             |

R4's [coordinator learning contract](../maia-agent/coordinator-learning.md) extends
this baseline with automatic scoped KB/memory/Skill authoring and reuse, not
ambient Pi-history migration. The existing `MAIA_AUTOMATIC_MEMORY_INJECTION_UNSUPPORTED`
disposition still rejects ambient injection and does not imply a shipped learning
operation. Qualify the new protocol/SDK/Node/CLI/Agent path before replacing any
source-action rejection with a verified target mapping. R4 stores KBs in Node
artifact/library records, memory in Node context records and learned Skills in
Node generated resources. The existing optional `memory-adapter` surface above
is a read projection, not write authority or an R4 prerequisite. Its Project-only
v1 inputs do not imply Workspace access. Extend closed schemas and grants before
exposing that scope; public CLI/API/SDK and any admitted adapter read the same
Node-owned records, including when automatic learning is disabled. Qualified R4
activation projections may include bounded policy-selected KB/memory as
`untrusted-data`, with source/export checks and selection/omission manifests;
full stores/raw history remain tool-only, not bulk prompt injection.

### Current profile inventory closure

Read-only direct-directory inspection found the following **33 extension owners**.
The names and source `README.md`/`HEADLESS.md` catalog are evidence of presence,
not enabled state or successful behavior. AG0 must inspect exact actions/docs/tests,
record source revision/digest/license and classify any configured package or
linked resource outside this direct inventory before closing the manifest.
Earlier table rows such as `pi-factory`, `pi-fleet`, `pi-cursor`, `pi-workflows`
and `pi-rlm` are historical disposition references, not newly observed packages.

| Observed source owner(s)                                                        | Mapping obligation beyond historical names                                                                                                                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pi-agents`, `pi-swarm`                                                         | Current supervised Session creation/control, messages, task-owned independent review and bounded observation; Node/Swarm authority rather than copying the local Pi supervisor       |
| `pi-tasks`, `pi-goal`                                                           | Preserve required work/goal lifecycle and evidence outcomes; extend existing reduced Maia implementations without introducing a public scheduling Task graph                         |
| `pi-interactions`, `pi-a2a`                                                     | Current private inbox/session-link receipts map to admitted Session messaging/lineage; external A2A interoperability is a separate protocol boundary, not implied by the source name |
| `pi-claims`, `pi-worktree`                                                      | Exact cooperative file/port reservation and explicit checkout create/list/remove; qualify ownership/recovery and clearly distinguish claims/worktrees from OS containment            |
| `pi-daemon`, `pi-crons`, `pi-routines`, `pi-rpc`                                | Separate session-owned processes/schedules from durable Node services/routines; do not import a second Factory/RPC host or legacy running-job authority                              |
| `pi-context`, `pi-custom-compactor`, `pi-memory`                                | Context accounting/compaction/recall/explicit memory with bounds and provenance; restore/prune/harvest require retention authority, not automatic private history copy               |
| `pi-config`, `pi-model-policy`, `pi-codex-pool`, `pi-vercel-policy`             | Admitted configuration, model/Connection policy, official account refresh/selection and data controls; no blind credential rewrite or quota bypass                                   |
| `pi-exa`, `pi-search`, `pi-mcp`                                                 | Bounded search/fetch/find/grep and reviewed tool/context adapters; provider-neutral grants and explicit external-data/secret policy                                                  |
| `pi-prompt`, `pi-prompt-conformance`                                            | Optional routing and prompt-budget/conformance behavior, never a mandatory brain or instruction-authority bypass                                                                     |
| `pi-projects`, `pi-cd`                                                          | Exact Project discovery/selection and directory scope; no hidden retarget of active Sessions through ambient cwd                                                                     |
| `pi-session-chrome`, `pi-session-title`, `pi-session-scratch`, `pi-terminal-ui` | Human-readable titles, usage/status, owned disposable scratch and TUI affordances; replaceable SDK projections with no parallel runtime state                                        |
| `pi-events`, `pi-telemetry`, `pi-safety`                                        | Durable/redacted observation and safety enforcement; preserve independent failure evidence and do not replace containment with a prompt or deletion tripwire                         |

Also classify Agent definitions, prompts, Skills, package-provided resources,
UI preferences/shortcuts and unexplained top-level source helpers. Each action
record links its local/headless/managed/user-interface exposure and executable
parity/failure tests. Missing or unverified behavior stays visible in R11/DF-19;
no importing source code, secrets or runtime state by directory recursion.

### System-prompt and Skill injection disposition

The source harness recommends the narrowest order: tool schema, short prompt snippet/guidelines, on-demand Skill, conversation message, static append prompt, bounded `before_agent_start`, then exceptional history/provider rewrites. Maia narrows it further:

| Source behavior                                                          | Maia rule                                                                                                                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| tool description/snippet/guidelines                                      | allowed only for registered granted tools; included in tool-manifest/context digest                                                                          |
| on-demand Skill                                                          | allowed only by exact eligible Skill ID through `skill.load`; body is budgeted and recorded                                                                  |
| root instructions                                                        | one root `AGENTS.md` at Session start; no `rules/` tree                                                                                                      |
| nested instructions                                                      | disabled by default; when enabled, nearest exact path only for one turn                                                                                      |
| `APPEND_SYSTEM.md`, arbitrary `SYSTEM.md`, full extension README/catalog | not discovered or loaded                                                                                                                                     |
| dynamic Goal/task context                                                | one bounded active Goal plus hot task summary, source-owned and digest-framed; full ledgers load only via tools                                              |
| automatic memory selection/injection                                     | ambient/private-history injection is rejected; R4's planned authorized scoped learning/retrieval uses Node admission and bounded untrusted context manifests |
| Factory/Fleet/RLM dynamic system prompts                                 | rejected because those runtimes do not exist in Maia Agent                                                                                                   |
| peer/A2A/Cursor messages                                                 | untrusted conversation data, never system authority                                                                                                          |
| trace/evaluation material                                                | untrusted evaluator input; never operational Agent context                                                                                                   |
| extension/provider history rewrite                                       | rejected unless a future protocol operation explicitly owns and audits it                                                                                    |

Prompt contributors have stable owner IDs, byte/token caps, exact digests, one insertion point, and idempotent compilation. A contributor cannot alter tool grants, actor authority, confirmation, Connection choice, or protocol policy.

## Current repository CLI registry and migration

The current `apps/cli` help registry exposes these families: `context`, `execution`, `help`, `project`, `receipt`, `run`, `session`, `status`, `terminal`, `version`, `workspace`, `monitor`, `turn`, `agent`, `provider`, `recovery`, `container`, `interaction`, `presentation`, `connection`, `integration`, and `mcp`. It distinguishes implemented usages from source-implemented candidates.

### Confirmed Project metadata candidate

```text
maia project create-preview --input-stdin
maia project create-confirm --input-stdin
maia project rename-preview --input-stdin
maia project rename-confirm --input-stdin
```

Create preview requires strict JSON `commandId`, `containerId`,
`expectedContainerRevision`, and `name`. Rename requires `commandId`,
`containerId`, `projectId`, `expectedRevision`, and `name`. Confirmation repeats
normalized preview inputs plus `inputDigest` and `proof`, not the whole response.
No caller-selected Project ID is accepted on create. Stdin is bounded to 8 KiB
and 32 chunks. JSON previews include a sensitive proof; text previews show
scope/name/revision/expiry without proof. Confirmations return Project metadata,
receipt, and delivery status without proof. Errors omit server diagnostic text.
There is no `--yes` or automatic confirmation; reconcile an ambiguous result
using its command ID and retry only the same binding.

Node creates only Project metadata inside an existing container, without any
repository, execution Workspace, Session, directory or active selection. Rename
changes only the Project label/revision. `project add`, list/show, Workspace and
Session commands are unchanged. These human-only source candidates remain
release-disabled and do not confer repository-free Session readiness.

### Workspace container candidate

```text
maia container list [--limit <1..100>] [--after <cursor>]
maia container show <container-id> [--limit <1..100>] [--after <cursor>]
maia container create-preview --input-stdin
maia container create-confirm --input-stdin
maia container rename-preview --input-stdin
maia container rename-confirm --input-stdin
```

These six source candidates use the same public SDK and authenticated Node
connection as other product commands. `container` is the wire name for a
user-facing Workspace container; `workspace` still means an execution context.
No `project add` or `session create` interface changes accompany this slice.

Preview stdin is strict JSON with `commandId` and `name`; rename also requires
`containerId` and `expectedRevision`. Confirmation adds `inputDigest` and `proof`
from the reviewed preview to that exact input. Input is limited to 8 KiB and
32 chunks. JSON preview stdout intentionally exposes the confirmation capability;
human text omits it and confirmations return receipts without proof. Do not log
preview output. Node owns validation, expiry, actor binding, CAS and replay.
There is no automatic confirmation or `--yes`. Pages remain bounded to 100 items;
opaque cursors cannot cross actor, operation or container scope. Reconcile an
ambiguous confirmation with `receipt show <command-id>` before new work.
Built-artifact qualification remains incomplete; these are not release-qualified.

### Port lease candidate

```text
maia port lease --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>] [--command-id <id>]
maia port renew <lease-id> --expected-revision <revision> [--command-id <id>]
maia port release <lease-id> [--command-id <id>]
maia port list [--session <session-id>] [--limit <1..100>] [--after <cursor>]
```

These four source candidates map one to one to `port.lease.acquire`, `renew`,
`release` and `list`, also served as the MCP tools `port_lease_acquire`,
`port_lease_renew`, `port_lease_release` and `port_lease_list`. A lease holds 1
to 8 TCP ports from the Node's range (`MAIA_PORT_RANGE`, default
`41000-41999`) for an exact Session or, without `--session`, for the caller.
The Node grants a port after a loopback connect and bind probe finds it free;
`--preferred` is a hint honored inside the range. Leases expire after 15
minutes unless renewed at their exact revision, end when their Session stops
or fails, and are reconciled at Node start. `release` is idempotent. A Session
holding leases at launch gets `MAIA_PORTS=<port>,<port>`; nothing else in its
environment changes.

Leases are advisory: the Node never restricts binds, never blocks a Session
over ports and never signals a process. `list` reports, per port, whether
something listens on it now (`probes[].inUse`; an asterisk in text output).
JSON output is the lossless result with its receipt. Typed failures are
`port_pool_exhausted` (retryable; counts leased and busy ports),
`port_lease_not_found`, `port_lease_expired` and `port_lease_conflict`.

### Implemented today

```text
maia agent [--continue] [--model <provider/model>] [--thinking <level>] [--verbose] [--] [prompt]
maia agent --print [--no-session] [--model <provider/model>] [--thinking <level>] [--] <prompt>
maia agent --json-events [--no-session] [--model <provider/model>] [--thinking <level>] [--] <prompt>
maia agent extension digest <path>
maia status
maia monitor
maia project add <repository> [--name <name>] [--command-id <id>]
maia project list [--limit <1..100>] [--after <cursor>]
maia project show <project-id>
maia receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]
maia receipt show <command-id>
maia session create <workspace-id> [--command-id <id>] [--connection <connection-id> | --executor <codex-cli|claude-code> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>]
maia session events <session-id> [--limit <1..32>] [--after <session-cursor>]
maia session list --project <project-id> [--limit <1..100>] [--after <cursor>]
maia session observe [<session-id>...] [--stall-after <10..86400 seconds>]
maia session show <session-id>
maia workspace list --project <project-id> [--limit <1..100>] [--after <cursor>]
maia workspace show <workspace-id>
maia workspace repo add <workspace-id> <repository> --expected-revision <revision> [--name <name>] [--command-id <id>]
maia version
maia recovery
```

`maia recovery` is a local, model-free installation check routed by the executable before importing the normal product CLI. It verifies bootstrap execution, the exact Node runtime, the product CLI payload, and the Agent harness payload. It loads no Project configuration or Agent extensions, starts no Node, makes no model call, and performs no repair mutation; failure directs the operator to reinstall a signed release.

`session create --executor <codex-cli|claude-code>` lets the Node pick the
account for a vendor executor Session (source candidate). It skips accounts that
are disabled, signed out, inside a limit window, used up (a live 5-hour or
weekly window at 100%) or out of free slots. Among the rest it binds the one
with the lowest share used across its live 5-hour and weekly windows (an
account without a usage snapshot counts as unused), then the one with the most
free slots, then by name, so it fills the least-used account first. Sessions
created in the last 10 minutes and not started yet hold their slot for this
choice. Create and start a Session back to back: the binding is final, because
a vendor thread lives in the account's own root, and a start that finds the
account full fails with exit 75, so create a new Session with a new command id.
The `session.created` event and the result's `executor` name the account. When
every account is busy, limited or used up the command fails with exit 75 and
names when the first one frees up. When every account is disabled or signed
out it fails with exit 70 and asks for a sign-in or a usage refresh. With no
account of that kind it fails with exit 66. `--connection`, `--executor` and
the Agent definition flags are mutually exclusive.

Session creation's three Agent definition flags are all-or-none. Key and version
are exact protocol string tokens (not numeric versions); digest must be `sha256:`
plus 64 lowercase hexadecimal characters. Invalid selections fail before transport.
Creation sends `definitionRef` and includes Node-returned `agentDefinitionRef`
when present in its compact result. This binds metadata only, never activation
or provider authority. Ordinary Node composition rejects unknown references until
a shipping definition catalog exists; no default definition is provisioned.
Omitting all three flags preserves unbound creation.

`session observe` reads live runtime state for every running Session, or for
the named ids (1..32). Each live Session reports its runtime (`codex-cli`,
`claude-code`, `pi`), the running turn and its elapsed time, native activity
(record count, last record kind such as `item/started:commandExecution`,
idle time, declined vendor requests) and process usage (CPU time, RSS,
process count; a value the platform cannot measure is absent, never zero).
Health is `idle` between turns, `working` while the runtime keeps producing
records, and `stalled` when a turn has been silent longer than
`--stall-after` (default 180 seconds). Observation never carries prompt or
model text; a named Session without a live runtime returns no `runtime`
field. Durable Session truth stays in `session show` and `session events`.

### Current candidate usages

Agent grant review is a release-disabled, human-only candidate. Both commands
require strict JSON on bounded stdin (8 KiB, 32 chunks), never argv proof flags.
Preview input is `{ commandId, definitionRef, expectedSessionRevision,
expectedWorkspaceRevision, operationIds, sessionId, workspaceId }` with exact
string revisions and a pinned definition reference. Confirmation adds only the
Node-issued `inputDigest` and `proof` to the same binding. `--json` preview output
includes that proof for trusted human review; text preview and all confirmation
output omit it. Node owns authorization and receipt-backed idempotency; models
cannot authorize grants. Neither command enables bound workers or dispatch.

```text
maia session agent-permission preview --input-stdin
maia session agent-permission confirm --input-stdin
```

```text
maia context show [--attached]
maia execution catalog
maia execution command run <instance-id> --expected-revision <revision> [--command-id <id>] -- <absolute-executable> [arguments...]
maia execution file read <instance-id> <relative-path> --expected-revision <revision> [--command-id <id>]
maia execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]
maia execution checkpoint show <checkpoint-id>
maia execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]
maia execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]
maia execution worktree status <workspace-id>
maia execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]
maia execution worktree remove plan <workspace-id>
maia execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]
maia execution placement create session <session-id> <instance-id> --expected-session-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]
maia execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id> --expected-attempt-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]
maia execution placement show session <session-id>
maia execution placement show attempt <attempt-id>
maia provider list
maia run create <workspace-id> <terminal-id> --graph-stdin [--command-id <id>]
maia run list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]
maia run show <run-id>
maia run task list <run-id> [--limit <1..32>] [--after <cursor>]
maia run task show <run-id> <task-id>
maia run inbox check <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1 [--limit <1..16>]
maia run inbox ack <run-id> --owner <run|dispatch> --owner-id <id> --delivery-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1 [--command-id <id>]
maia run question open <run-id> <dispatch-id> --subject <text> --body-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]
maia run question reply <run-id> <dispatch-id> <question-id> --answer-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]
maia run question cancel <run-id> <dispatch-id> <question-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]
maia run dispatch show <run-id>
maia run dispatch settle-terminal <run-id> <dispatch-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]
maia session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision> [--command-id <id>]
maia session inbox check --attached [--limit <1..16>]
maia session message send <recipient-session-id> --attached --subject <text> --body-stdin [--command-id <id>]
maia session resume <session-id> --expected-revision <revision> [--command-id <id>]
maia session start <session-id> --expected-revision <revision> [--command-id <id>]
maia session stop <session-id> --expected-revision <revision> [--command-id <id>]
maia session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>
maia session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch> [--command-id <id>]
maia session relocate show <relocation-id>
maia session relocate reconcile <relocation-id> --expected-operation-revision <revision> [--command-id <id>]
maia terminal create <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>]
maia terminal controller request <terminal-id> [--terminal-generation <1..65535>] --lease-ms <1000..30000> [--command-id <id>]
maia terminal controller request show <terminal-id> <controller-request-id> [--terminal-generation <1..65535>]
maia terminal controller acquire <terminal-id> <controller-request-id> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia terminal controller release <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia terminal events <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]
maia terminal input write <terminal-id> --input-stdin --input-id <id> --input-sequence <1..2147483647> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]
maia terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]
maia terminal resize <terminal-id> --columns <2..500> --rows <2..300> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia terminal show <terminal-id>
maia terminal signal <terminal-id> --signal <hangup|interrupt|terminate> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia terminal close <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> [--terminal-generation <1..65535>] --expected-revision <revision> [--command-id <id>]
maia turn interrupt <turn-id> --expected-revision <revision> [--command-id <id>]
maia turn send <session-id> --prompt-stdin --expected-revision <revision> [--command-id <id>]
maia turn show <turn-id> [--include-content]
maia turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]
maia workspace execution show <workspace-id>
maia workspace execution set <workspace-id> (--profile <profile-id> | --policy <policy-id>) --expected-revision <revision> [--command-id <id>]
maia workspace execution clear <workspace-id> --expected-revision <revision> [--command-id <id>]
```

`session stop` commits the stop before it ends the live runtime, so a crash
between the two still leaves the Session stopped; it waits at most 3 seconds
for the runtime's teardown, which continues after it answers. Queued turns fail as
`turn_rejected`, an in-flight turn settles `outcome-unknown`
(`runtime_exited`), and the activation keeps its runtime thread. `session
resume` reopens a `stopped` or `failed` Session: with a recorded thread it
recovers that Codex thread or Claude Code session with its context, otherwise
it launches fresh. Resume still applies the Node Session cap, the account's
slot cap and its vendor limit window, and fails with retryable exit 75 while
the previous runtime is still stopping. Both take the Session revision for
compare-and-set and replay by command id.

`turn wait` holds until every listed turn (1..16) settles, or with `--any`
the first one: `completed`, `failed`, `interrupted` or `outcome-unknown`. The
CLI repeats bounded Node waits of at most 4 seconds until `--timeout`
(default 600 seconds), prints one line per turn (id, state, revision,
Session, failure reason) and exits 74 when the turns have not settled. It
never returns turn text; `turn show --include-content --json` does.

### Target migration decisions

| Current family                                       | Target                                                                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| interactive current `agent`                          | target `maia agent` local entrypoint; managed work uses `session`                                                      |
| `context show`                                       | `context inspect`, `context lint`, `context explain`                                                                   |
| `provider list`                                      | `connection list` plus `model list`                                                                                    |
| `workspace`                                          | internal Project workspace projection; no competing top-level user concept unless a real multi-repository need remains |
| `run`, `turn`, dispatch/task graph                   | internal persistence/event records projected through Agent Session; no public graph/Task language                      |
| `execution`, placement, controller/terminal leases   | Node/Swarm private operations or bounded native tools; not general public product grammar                              |
| `session`                                            | retained and normalized as Agent Session                                                                               |
| `receipt`, `project`, `status`, `monitor`, `version` | retained with canonical envelopes                                                                                      |

No current command is silently redefined. Migration requires explicit compatibility mapping, state migration, deprecation output, and contract tests.

## Release verification

Before publishing the reference as implemented:

1. generate CLI usages and operation tables from `packages/protocol`;
2. run `maia contract check --json` and store its registry digest;
3. compare generated CLI JSON Schema, SDK types, HTTP/OpenAPI, model tools, and voice tools;
4. snapshot redacted success and each typed error class;
5. verify every mutation's risk, authority, CAS, idempotency, confirmation, event, and receipt behavior;
6. scan outputs for secrets and overlapping semantic fields;
7. run packed CLI tests against a clean local Node;
8. update this file in the same change as any vocabulary, command, schema, or operation change.
