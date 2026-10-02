# Effect boundaries

Status: Implemented (R0b EF2-P0, [decision](./decisions.md#d-066)). The
[`maia-effect` ESLint rules](../scripts/eslint/effect-boundaries/index.mjs)
run at error severity in every ESLint config, and the code that predates them
sits in a shrink-only [baseline](#baseline). The per-package EF2 migrations in
the [roadmap](../ROADMAP.md#r0b--effect-everywhere-minimal-dependencies-and-robust-tests)
only shrink it. The [repository rules](../AGENTS.md#effect-everywhere-in-typescript)
own the requirement; this page says what the lint checks and what to write
instead.

**Scope.** Application code: every file in a workspace `src/` (`apps/*`,
`packages/*`, `services/*`) except tests (`*.test.*`, `*.spec.*`), `testing/`
support and declaration files. The site has no `src/`; package `scripts/` and
repository tooling are out of scope (Effect applies there only to scripts that
orchestrate processes, by review). [Tests](./testing.md) have their own rules.

| Rule                    | Reports                                                                                                 | Write instead                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `promise-orchestration` | `new Promise`, `Promise.all/race/allSettled/any/withResolvers/try`, `async` functions, `await`          | `Effect.fn`, `Effect.gen`, `Effect.all`, `Effect.race`, `Effect.callback`                                                 |
| `restricted-imports`    | `node:child_process`, `node:fs`, `fs/promises`, `node:http(s)`, `node:events`, `xstate`, `jsonc-parser` | `ChildProcess` (`effect/process`), `FileSystem`, `HttpClient` and `HttpServer` (`effect/http`), `PubSub`/`Queue`/`Stream` |
| `raw-globals`           | `fetch`, `setTimeout`, `setInterval`, `queueMicrotask`                                                  | `HttpClient`, `Effect.sleep`, `Effect.timeout`, `Schedule`, `Effect.yieldNow`                                             |
| `ambient-reads`         | `process.env`, `JSON.parse`, `Date.now()`, `new Date()`, `Math.random`, `randomUUID`                    | `Config`, `Schema.fromJsonString`, `Clock`, `DateTime`, `Random`, `Crypto`                                                |
| `module-state`          | top-level `let` and `var`                                                                               | a `Ref` owned by the service's `Layer`                                                                                    |
| `error-classes`         | `class … extends Error` (and the other built-in errors)                                                 | `Data.TaggedError`, `Schema.TaggedError`                                                                                  |
| `console-output`        | `console.*`, `node:console`                                                                             | `Effect.log*` with a `Logger` layer; the `Console` or output service                                                      |

Floating promises are already an error in every package through the shared
profile's `@typescript-eslint/no-floating-promises` (`strictTypeChecked`); no
second rule repeats it.

## Promise orchestration

Write a workflow as `Effect.fn` or `Effect.gen` and `yield*` its steps. Lift a
third-party Promise once, in its adapter, with `Effect.tryPromise` (or
`Effect.promise` when it cannot fail), and a callback API with
`Effect.callback`. Run a program once at the process entry, not in every
function. The Expo client has no single entry: its React hooks, event
handlers and vendor callbacks start programs only through the runtime bridge
in `apps/client/src/platform/runtime`, which returns a canceller for effect
cleanup and reports every exit. The CLI runs one program per process through
`runProcessMain` in `apps/cli/src/bootstrap`; its startup path loads Effect
Schema, `Stream` and Node's `Stdio` through local dynamic imports on first
use, because evaluating them costs every `help` and `--version`.

## Restricted imports

Processes go through `ChildProcess` from `effect/process` with the
`NodeChildProcessSpawner` layer, files through `FileSystem` with the
`NodeFileSystem` layer, HTTP calls through `HttpClient`, and events through
`PubSub`, `Queue` or `Stream`. XState is being replaced by Effect: model a
machine as a service with `Ref` or `SubscriptionRef` state and `Effect.fn`
transitions. `jsonc-parser` leaves with the unwired Node configuration code
([D-065](./decisions.md#d-065)). Type imports load nothing and pass,
including `import { type X }` (the repository does not set
`verbatimModuleSyntax`).

## Timers and fetch

`Effect.sleep`, `Effect.timeout` and `Schedule` read the `Clock`, so
`TestClock` drives them in tests and interruption cancels them. Use
`Effect.yieldNow` or a `Deferred` instead of `queueMicrotask`.

## Ambient reads

Configuration comes from `Config` with a `ConfigProvider` layer; tests provide
one instead of setting variables. JSON is decoded with
`Schema.decodeUnknownEffect(Schema.fromJsonString(schema))`. Time comes from
`Clock.currentTimeMillis` or `DateTime.now`, random numbers from `Random`, and
identifiers from the `Crypto` service or one `IdGenerator` service per
package (client-core and the client each define one as a context reference
whose default draws from `Random`, so tests seed or replace it).

## Module state

A top-level `let` is shared by every runtime and test in the process. Keep the
state in a `Ref` (or `SynchronizedRef`) that the owning service's `Layer`
creates.

## Typed errors

Declare each failure with `Data.TaggedError` or `Schema.TaggedError` and fail
through the Effect error channel, so callers match it by `_tag`.

## Logging and output

Log with `Effect.log`, `Effect.logWarning` and `Effect.logError` under a
`Logger` layer. Write command output through the `Console` service or the
command's output service.

## Boundary adapters

A thin adapter lifts a native, framework or vendor API into Effect. The
[policy object](../scripts/eslint/effect-boundaries/policy/policy.mjs) lists
each adapter file with the exact `rule/messageId` capabilities it may use;
every other rule still applies to it.

- **SDK Promise facade:** the public SDK API and its `MaiaTransport` return
  Promises and take `AbortSignal`; its two public error classes extend `Error`
  so public declarations never reach `effect`. The facade runs each operation
  of the SDK's Effect-native core once ([D-068](./decisions.md#d-068)), and
  one module reads the platform `fetch` that the public
  `NodeApiTransportOptions.fetch` option defaults to.
- **Pi adapters:** Pi's session factories, tool `execute` callbacks and event
  handlers take or return Promises. The managed worker and the agent runner
  mix Pi calls with Maia-owned lifecycle and dispatch, so they are not listed.
- **Tauri, DOM and React bridges:** Tauri `invoke`, `getUserMedia`,
  `React.lazy`, a document-scoped stylesheet and a focus change after render.
- **Secure filesystem:** `restricted-imports` counts each `node:fs` name
  apart. The primitives Effect's `FileSystem` lacks (a no-follow `open` and
  its raw descriptors, `lstat`, bigint descriptor identity through `fstat`,
  `opendir`, the executable `access` check, `constants`) report as
  `secureFileSystem`, which listed files may import; their plain operations
  (`mkdir`, `readFile`, `rename`) still count against them.
- **Node API HTTP server** and **native process host:** the hardened loopback
  servers keep `node:http`; the process host spawns its helper and process
  trees.
- **Expo platform adapters** need no allowance today.

A file that mixes an adapter callback with ordinary logic is not listed; its
counts stay in the baseline until the adapter part moves into its own thin
module. Adding an entry needs review. `pnpm lint:policy` fails when a listed
file no longer uses an allowance, so the list only shrinks too.

## Baseline

The `effectBoundaries` section of `scripts/quality/lint-policy-baseline.json`
records each `(rule, path)` with its occurrence count, exactly like the
[source-organization baseline](./source-organization.md#legacy-baseline).
ESLint stays silent on a file while its count is at most the recorded one and
reports every occurrence in it once the count grows, so new code fails at
once. `pnpm lint:policy` prints the counts per rule and workspace and fails on
growth or stale entries. After a migration, run
`node scripts/eslint/effect-boundaries/audit/audit.mjs --prune`, which lowers
or removes entries and never adds one, and commit the smaller file.

Limits: the rules read syntax, not types. They do not see a Promise returned
by a helper, `.then` chains, `Effect.runPromise` islands, `throw` or
`try`/`catch`. A binding shadows a global name only inside the scopes that
declare it, and an alias of a global object (`const clock = Date;
clock.now()`) passes `ambient-reads`. Reviewers still check those.
