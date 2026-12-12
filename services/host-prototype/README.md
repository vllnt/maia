# @maiaos/host-prototype

A throwaway prototype of the `host` process
([architecture](../../docs/contributing/architecture.mdx#one-language)),
written in TypeScript on Effect so that
[`pnpm native:gate`](../../docs/contributing/development.mdx#native-gate)
can measure how far such a process is from a native build.

**Status: Source candidate.** The package is private and unpublished, and
nothing starts it. It is evidence for the native-compilation go/no-go, not
the host Maia ships: the Node still runs every program under the native
process host in [`services/node/native`](../node/native).

## What it does

It speaks a subset of the process-host wire, version 3
([`protocol.h`](../node/native/process-host/protocol.h)): 48-byte frames over
standard input and output. Of the ABI's 23 opcodes (12 Node requests, 11
host replies) it reads LAUNCH, START and TERMINATE and writes PREPARED (with
the SHA-256 receipt), STARTED, STDOUT_DATA, STDERR_DATA, EXIT and FAILED.
One launch runs one program, without limits, a terminal, a lease or
standard input. Closing standard input ends the program.

Effect services: `ControlChannel` (frames over `Stdio`) and `Host` (the
state machine, a `ChildProcessSpawner` and a `Crypto`), each with a `Layer`;
typed `FrameError` failures; the program runs in the connection's scope.

## Checks

The folder is its own install root, outside the repository's workspace, on
Effect 4.0.0: the only release whose default build scriptc compiles to a
standalone executable
([native programs](../../docs/contributing/development.mdx#native-programs)).
It imports no `@maiaos/*` package, whose Effect is newer.

```sh
pnpm native:programs  # install from its own lockfile, then lint, typecheck and test
pnpm native:gate @maiaos/host-prototype  # build it natively and check the outcomes
```

The gate passes on outcomes: the default build links no Node or V8 and
prints what Node prints for the fixed input in `fixtures/outcome/`
([outcome gate](../../docs/contributing/development.mdx#outcome-gate)).
