# Source control protocol

`maia.feature/source-control/v1`: the source-control providers the Node
reads through the person's own CLI, provider-neutral (D-348). GitHub
through `gh` is the one provider today (D-461).

| Method                             | Kind | Risk | Receipt |
| ---------------------------------- | ---- | ---- | ------- |
| `source-control.status`            | read | read | no      |
| `source-control.repositories.list` | read | read | no      |

`source-control.status` takes no parameters. The answer lists each provider with its
`id`, `label` and `support`:

- `supported`: its `state` (`ready`, `tool_missing`, `signed_out`,
  `host_authority_off`, `tool_outdated` or `unavailable`), the CLI's
  `command` and `version`, the signed-in `accounts` (host, login, whether
  active, token scopes) and, for a state other than `ready`, a `reason` and
  the one `command` that fixes it.
- `not_supported`: named only; clients show a muted note.

The Node reads the CLI's status and never its token; nothing in the answer
is a credential.

`source-control.repositories.list` takes an optional `query` of at most
256 bytes. Without it, the answer lists the signed-in account's own
repositories, its collaborations and its organizations', the latest push
first; with it, the ones whose name holds the text, the account's own
first, then the provider's search (`owner/text` looks under one owner).
Each repository carries its `host`, `owner/name`, `private`, and when
known its `description` and `pushedAt`, at most 50. `state` is `ready`
for a list, or the reason the list is empty (`tool_missing`,
`signed_out`, `host_authority_off`, `rate_limited`, `unavailable`);
`limited` says more matched than the answer holds.
