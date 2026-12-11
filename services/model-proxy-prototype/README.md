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

```sh
pnpm --filter @maiaos/model-proxy-prototype test
pnpm native:gate @maiaos/model-proxy-prototype --entry src/bin/main.ts
```

The gate fails today: the measured numbers are in
[development](../../docs/contributing/development.mdx#native-gate).
