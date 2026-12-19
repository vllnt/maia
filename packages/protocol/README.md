# @maiaos/protocol

The operation registry and Effect Schema contracts that Maia Node and every
Maia OS client agree on: operation IDs, request and response envelopes, errors,
receipts and MCP tool definitions.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

Node.js 24.24.0.

## Install

```sh
pnpm add --config.minimum-release-age-exclude='@maiaos/*' @maiaos/protocol@canary
```

## Usage

Validate a Maia payload with a runtime schema:

```ts
import {
  MAIA_PROTOCOL_VERSION,
  projectListParametersSchema,
} from "@maiaos/protocol";

const parsed = projectListParametersSchema.safeParse({
  afterCursor: "0",
  limit: 20,
});
if (parsed.success) console.log(MAIA_PROTOCOL_VERSION, parsed.data.limit);
// maia.protocol/v1alpha1 20
```

Every schema exposes `parse` and `safeParse`, and its TypeScript type is
inferred from it. To call a running Node, use
[`@maiaos/sdk`](https://github.com/vllnt/maia/blob/main/packages/sdk/README.md).

## Status

**Source candidate.** This package is the single source of truth for Maia's
wire contracts: the Node validates every request against it, and the SDK, CLI
and MCP server are generated from it or checked against it. The contracts
carry the `maia.protocol/v1alpha1` identifier, and additions to it are listed
in the [compatibility
policy](https://maia-os.vllnt.com/en/docs/reference/contracts#version-and-compatibility-policy).

A client states its version in `protocolVersion` on every request. The Node
serves the versions in `MAIA_SUPPORTED_PROTOCOL_VERSIONS` and refuses any other
with `protocol_incompatible` (HTTP 426) and a message that names both sides,
before a handler runs or a row is written. A request on a served version is
answered in that version, so a client on an older served version reads every
answer. A version bump adds an entry and keeps the old one until the release
that stops serving it.

## Links

- [Normative contracts](https://maia-os.vllnt.com/en/docs/reference/contracts)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
