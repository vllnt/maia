# @maiaos/model-proxy-prototype

A throwaway prototype of the `model-proxy` process
([architecture](../../docs/contributing/architecture.mdx#one-language)),
written in TypeScript on Effect so that
[`pnpm native:gate`](../../docs/contributing/development.mdx#native-gate)
can measure how far such a process is from a native build.

**Status: Source candidate.** The package is private and unpublished, and
nothing starts it. It is evidence for the native-compilation go/no-go, not
the model proxy Maia ships.

## What it does

It reads a configuration file, named by its first argument, with a
provider's `baseUrl` and `apiKey`, and keeps the key as a `Redacted` value.
Each line on standard input is one OpenAI-compatible chat completion
request (`model` and `messages`); the proxy forwards it to
`<baseUrl>/chat/completions` with the key as a bearer token and writes one
line back: `{"status", "body"}`, or `{"error"}` for a line it cannot decode
or a provider it cannot reach. The key reaches the provider's
`Authorization` header and no output.

Effect services: `ProviderKey` (the configuration, through `FileSystem`,
`Stdio` and `Schema`) and `ModelProxy` (through `HttpClient`), each with a
`Layer`; typed `ProxyError` failures.

## Checks

The folder is its own install root, outside the repository's workspace, on
Effect 4.0.0: the only release whose default build scriptc compiles to a
standalone executable
([native programs](../../docs/contributing/development.mdx#native-programs)).
It imports no `@maiaos/*` package, whose Effect is newer.

```sh
pnpm native:programs  # install from its own lockfile, then lint, typecheck and test
pnpm native:gate @maiaos/model-proxy-prototype  # build it natively and check the outcomes
```

The gate passes on outcomes: the default build links no Node or V8 and
prints what Node prints for the fixed input in `fixtures/outcome/`
([outcome gate](../../docs/contributing/development.mdx#outcome-gate)).
