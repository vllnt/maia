# Tool rules protocol

`maia.feature/tool-rules/v1`: a Project's allow, ask and deny rules for
its agents' commands and file changes. A person writes them in
`.maia/tool-rules.json` in the canonical checkout of the Project's first
repository; the Node reads them and decides a matching approval request
with the receipt a person's decision gets.

- `project.tool-rules.show` (read, no receipt) takes a `projectId` and
  answers the rules in order, with `source` `file`, or `none` and no
  rules when the Project holds no rules file.

A rule is `{ action, kind, prefix }` for a `command` or
`{ action, kind, path }` for a `file_change`; `action` is `allow`, `ask`
or `deny`. A file holds `schemaVersion` 1 and at most 64 rules, each match
at most 512 bytes without control characters; a path glob is relative.
