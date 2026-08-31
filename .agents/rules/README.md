# Agent Rule Files

`.agents/rules/` contains focused Markdown files that coordinators and
workers should follow when operating in this checkout. Each file owns one
operating concern. These files are agent-operating rules, not product
specifications or runtime promises.

| File                                   | Owns                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| [model-routing.md](./model-routing.md) | Token-efficient model selection, placement, worker reuse, and evidence reporting |

Add a README when introducing another important child. Do not store secrets,
account-specific limits, or ephemeral terminal identifiers here.
