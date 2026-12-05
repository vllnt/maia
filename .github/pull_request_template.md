<!--
Title: a Conventional Commit, as the squash commit will read.
This description becomes the squash commit message:
- Hard-wrap prose at 72 columns.
- Use lists, not tables.
- Start with one short paragraph: what changes and why.
- To accept a metric change, end this description with its
  Metrics-Accepted line, then rerun the failed Metrics job. Growth over
  budget also needs a Growth-Accepted commit trailer to pass pre-push.
- If a commit carries a Growth-Accepted or Metrics-Accepted line, end
  this description with the paragraph that
  `node scripts/quality/description-trailers.mjs --print --base origin/main`
  prints, with nothing after it.
Delete this comment and every section that does not apply.
-->

### What changes

- **`path/to/file`:** what it does now.

### Verification

- `pnpm check:changed`: the result you saw.
- `command`: the result you saw.

### Checklist

- [ ] Conventional Commits, one atomic change, no secrets.
- [ ] Tests at the lowest useful boundary.
- [ ] Pages in `docs/` updated when user-facing text changes.
- [ ] The slice's row file under `roadmap/` updated when its status changes.

### Not observed

- What was not run or not seen, so nobody assumes it was.

### Decision

D-NEW: a decision that outlives this task. A maintainer assigns the
number at merge. Delete this section when there is none.
