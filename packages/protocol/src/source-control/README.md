# Source control protocol

`source-control.status` (`maia.feature/source-control/v1`): the
source-control providers the Node reads through the person's own CLI,
provider-neutral (D-348). GitHub through `gh` is the one provider today
(D-461).

| Method                  | Kind | Risk | Receipt |
| ----------------------- | ---- | ---- | ------- |
| `source-control.status` | read | read | no      |

The request takes no parameters. The answer lists each provider with its
`id`, `label` and `support`:

- `supported`: its `state` (`ready`, `tool_missing`, `signed_out`,
  `host_authority_off`, `tool_outdated` or `unavailable`), the CLI's
  `command` and `version`, the signed-in `accounts` (host, login, whether
  active, token scopes) and, for a state other than `ready`, a `reason` and
  the one `command` that fixes it.
- `not_supported`: named only; clients show a muted note.

The Node reads the CLI's status and never its token; nothing in the answer
is a credential.
