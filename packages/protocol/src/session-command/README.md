# Session command protocol

Source candidate for a Session's native slash commands (`X2a`,
[D-235](https://maia-os.vllnt.com/en/docs/decisions#d-235)). Each executor declares the commands its
transport takes, from a harness version on, and a class for each. The Node
runs no other command.

## Classes

| Class       | What the Node does                                                     |
| ----------- | ---------------------------------------------------------------------- |
| `read-only` | Sends it as the Session's next turn at once.                           |
| `mutating`  | Returns a preview; only a person's `session.command.confirm` sends it. |
| `refused`   | Never runs it. It names what it changes and may name a Maia operation. |

A refused command changes permissions, login, the working directory or the MCP
servers, which Maia owns itself.

## Operations

| Method                    | Kind     | Coordinator tool | Receipt    |
| ------------------------- | -------- | ---------------- | ---------- |
| `session.command.list`    | read     | yes              | no         |
| `session.command.send`    | mutation | yes              | the turn's |
| `session.command.preview` | preview  | no               | no         |
| `session.command.confirm` | mutation | no               | the turn's |

`session.command.send` is the pass-through: a read-only command returns the
`turn.send` receipt of the turn that carries it, and a mutating one returns its
preview with `outcome: "preview"` and no receipt. A coordinator cannot confirm,
so a bot's mutating command never runs without a person. A bot's command
waits as a proposal in its person's inbox; the approval is that person's
confirmation, and the Node confirms the preview with `session.command.confirm`.

A command the executor does not declare, or declares `refused`, fails with
`session_command_refused` and the command's name. So does a `turn.send` whose
text is a command line naming a command the executor declares
(`parseSessionCommandLine`), so the class policy has no way around it.

## Command line

The turn carries `/<name>` or `/<name> <arguments>` (`sessionCommandLine`).
A name is 1 to 32 lower-case letters, digits and hyphens, starting with a
letter; arguments are 1 to 4096 UTF-8 bytes with no control character.

See the [parent harness boundary](../harness/README.md) and the
[package README](../../README.md).
