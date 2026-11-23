# Packages

Shared libraries of Maia OS. Each package has one clear owner and is extracted
only when at least two real consumers need it.

| Package                                  | npm                | What it is                                                             |
| ---------------------------------------- | ------------------ | ---------------------------------------------------------------------- |
| [`protocol`](./protocol/README.md)       | `@maiaos/protocol` | Operation registry, Effect schemas, errors, events and receipts        |
| [`sdk`](./sdk/README.md)                 | `@maiaos/sdk`      | Typed TypeScript client for Maia Node                                  |
| [`agent`](./agent/README.md)             | `@maiaos/agent`    | `maia agent` and the managed worker on the official Pi SDK             |
| [`client-core`](./client-core/README.md) | private            | Platform-neutral client use cases between renderers and the SDK        |
| [`web-ui`](./web-ui/README.md)           | private            | Shared web screens over client-core records for a host's SDK transport |

Desktop platform adapters live with their only consumer in
[`apps/client/src/platform/desktop`](../apps/client/src/platform/desktop/README.md).
Effect is the default runtime for application logic. See
[architecture](https://maia-os.vllnt.com/en/docs/architecture).

## Development

Run a package's checks with its filter, for example:

```sh
pnpm --filter @maiaos/sdk build
pnpm --filter @maiaos/sdk test
```

The [development guide](../docs/contributing/development.mdx) covers setup, worktrees and the
repository gates.

## Source organization

The [scope-first source organization contract](../docs/contributing/source-organization.mdx)
owns folder boundaries, export-only indexes, colocated tests and ESLint
enforcement within the existing packages. A source-present implementation is
not automatically verified or release-qualified.
