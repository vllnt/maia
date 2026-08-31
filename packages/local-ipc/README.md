# `@maiaos/local-ipc`

> **Publication status:** Source-implemented candidate, canary-only. npm
> canaries use the `canary` dist-tag for installation evidence and remain
> `releaseQualified: false`. No stable version is released. npm automatically
> creates a `latest` tag on first publication even with `--tag canary`; that tag
> points only to an unqualified canary and is not a stable-release claim.

Pure host-platform location compatibility for one Maia node's local IPC.

The package computes the runtime directory, socket or named-pipe endpoints,
credential, connection descriptor, and lock locations from an explicit
platform/user/profile input. It performs no filesystem I/O and owns no node,
SDK, transport, or process lifecycle. `maia-node` creates and validates those
artifacts; `@maiaos/sdk/node` discovers and authenticates them.

Application clients should use `@maiaos/sdk`, not this package directly.

The current product resolves one desktop-local profile. This package is not a
client node directory, pairing store, or node-bootstrap provider, and its
`profile` input is a location discriminator rather than a company/sovereignty
boundary. Planned multi-node creation must allocate independent operational
roots and credentials through the bootstrap contract in
[ADR-014](../../services/README.md#adr-014);
clients then register the resulting node through client-core and the SDK.
