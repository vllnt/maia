# GitHub protocol

Source candidate for the pull requests a Session watches (`P1-33 PR1`) and
the optional GitHub App Connections that can read them. By default the Node
reads through the host's own signed-in `gh` CLI under host authority, with
no GitHub App (D-461). Maia reads GitHub, and writes only after a person
confirms: a Session's ship (`session.git.ship.*`) commits, pushes and opens or
updates its pull request, `pr.merge.*` merges one, and `pr.checks.rerun.*`
reruns its failed Actions jobs.

## Operations

| Method                     | Kind     | Exposure                       | Receipt |
| -------------------------- | -------- | ------------------------------ | ------- |
| `connection.github.create` | mutation | CLI only                       | yes     |
| `connection.github.show`   | read     | CLI, web                       | no      |
| `connection.github.revoke` | mutation | CLI only                       | yes     |
| `pr.link`                  | mutation | CLI, web, Session tool `pulls` | yes     |
| `pr.merge.preview`         | preview  | CLI, Session tool `pulls`      | no      |
| `pr.merge.confirm`         | mutation | CLI, a person only             | yes     |
| `pr.status`                | read     | CLI, web, Session tool `pulls` | no      |
| `pr.unlink`                | mutation | CLI, web, Session tool `pulls` | yes     |
| `pr.watch`                 | mutation | CLI, web                       | yes     |
| `pr.checks.log.read`       | read     | CLI, Session tool `pulls`      | no      |
| `pr.checks.rerun.preview`  | read     | CLI, Session tool `pulls`      | no      |
| `pr.checks.rerun.confirm`  | mutation | CLI, a person only             | yes     |

No operation reviews or comments. `pr.merge.confirm` merges at the head the
preview read; only a person confirms it, and a Session's `pr_merge_preview`
becomes an Inbox confirmation. An authenticated operator
without an Invocation attachment may call every operation. A Session may call
`pr.link`, `pr.status`, `pr.unlink`, `pr.checks.log.read` and
`pr.checks.rerun.preview` for its own links alone, through its Maia tools
(`pulls` group); the Node refuses any other Session's with `role_denied`.
Watching and confirming a rerun stay a person's grant.

## Check logs and reruns

- `pr.checks.log.read` returns the end of the head commit's failed check
  runs' logs (5 at most), or of one run by `checkRunId`: an Actions job's
  log, or the run's own output when no Actions job ran it (`source`). Each
  `untrustedLogTail` holds 16 KiB at most and 64 KiB across the answer; the
  Node reads 8 MiB of a log at most, strips control characters, masks
  credential shapes as `***` and stores none of it: a Session's history
  keeps a marker in place of the tool's output. An App link follows the
  log's redirect by hand, 3 hops at most, to GitHub's Actions log hosts
  over https alone. It is operator-only: a
  log is the code host's text beyond the Node's own records, so a paired
  reader credential, a bot's included, gets `role_denied`. A pull request
  takes 10 reads an hour and an actor 30, counted by repository and number,
  so a new link does not reset them; the next read is `saturated`.
- `pr.checks.rerun.preview` lists the head's failed runs, each `supported`
  when Actions reruns it, and returns an `inputDigest` and a `proof` valid
  until `validUntil` (2 minutes). The proof is an HMAC under a key the Node
  keeps in memory, so a restart voids it. It binds the actor, the link, the
  command ID, the head commit and the failed runs, so it confirms only under
  the command ID that previewed it. A Session's preview carries no proof:
  a person confirms. `scope` is `job-and-dependents`: Actions reruns each
  job with the jobs that depend on it, and the digest binds that scope.
- `pr.checks.rerun.confirm` takes the preview's digest and proof, reads the
  head again and refuses with `storage_conflict` when the head moved or the
  failed runs changed. The Node confirms one rerun at a time. It claims the
  rerun first, in one transaction: a slot of the head commit's 3, counted
  by repository, number and head commit, and the command's jobs. Then it
  asks the code host to rerun each supported job, journals a receipt
  (target `pr-check-rerun`, one per actor and command) and emits
  `pr.checks.rerun`. A retried command ID returns its first receipt
  without a second rerun; one whose claim has no receipt is
  `storage_conflict` and never asks the code host again. A refused rerun
  keeps its slot.

## Connection

- A GitHub Connection names one App installation: `appId`, `installationId`
  and a lower-case `name`. Its first revision is `1`; `revoke` advances it by
  one and the state becomes `revoked`. A revoked Connection polls nothing:
  the Node checks the link's Connection before each read and again before
  it records the result, so a read in flight at the revocation records
  nothing. A reading recorded before then stands.
- The App's private key travels once, in `connection.github.create`, as a PEM
  block of at most 4096 characters. The Node keeps it in its secret store as
  base64url PKCS#8 (RSA, 2048 bits or more) and never returns, logs or
  journals it. `keyCustody` says what the call did with the key: `stored` it,
  or `kept` the key already in custody for that Connection, which a retry of
  the same command finds and never replaces.

## Link and watch

- `pr.link` binds one Session to one pull request: `owner/name` and a number,
  or its github.com address (`url`, any trailing path such as `/files`), never
  both. Without `connectionId` the Node reads it through the host's `gh`; it
  refuses the link, recording nothing, while host authority is off
  (`host_authority_disabled`) or `gh` is missing or signed out
  (`configuration_invalid`, naming which). With `connectionId` it reads
  through that App Connection. A Session links at most 5 pull requests at
  once. A new link is not watching and names no author.
- `pr.unlink` ends one link at an exact revision: it stops watching, records
  `unlinkedAt` and advances the revision by one. An unlinked link leaves
  `pr.status` and the watch, frees its place among the 5, and the same pull
  request can be linked again as a new link. Unlinking one already unlinked
  is a `storage_conflict`.
- `pr.watch` turns watching on or off at an exact revision and replaces the
  allow-list of comment and review authors (at most 20 logins,
  case-insensitive). The Node polls at most 15 watched links, and at most 4
  of them through the host's `gh`, whose sign-in shares one hourly rate limit
  with everything else the person runs; each poll makes five reads, and an
  open pull request's every fifth poll, and its first after a new head, adds
  a timeline read.
  `pr.watch` refuses a link past either cap with `storage_conflict`, naming
  it.
- `pr.status` shows, per live link, what the Node last read, why the last poll
  failed (`not_found`, `rate_limited`, `unauthorized`, `unavailable`) and how
  many events woke the Session (`delivered`) or did not (`skipped`). A link
  read through the host's `gh` also carries `summary`, watched or not: the
  title, state, draft, checks, review, merge state and address, through the
  Workspace's cached code host read, which shares its 30 reads a minute with
  the pull request and issue lists. When that read fails, `summaryError`
  names why (`gh_missing`, `gh_signed_out`, `host_authority_off`,
  `no_access`, `rate_limited`, `unavailable`) instead; never both.

## The pull request's address

- A reading (`statuses[].observation` of `pr.status`) carries `webUrl`: the
  pull request's address exactly as GitHub gave it. The Node never builds one
  from the repository and the number, and a client shows this one or none.
- `webUrl` is optional. It is absent while a link has no reading (it was never
  watched, or no poll succeeded yet), on a reading the Node stored before it
  kept the address (the next successful poll adds it), and when GitHub gave no
  address that passes the grammar.
- The grammar: absolute `https`, a plain host name with an optional port, no
  credentials, printable ASCII without a space, at most 2048 characters. The
  Node leaves out an address that fails it and keeps the rest of the reading.
- The link row (`link` in `pr.link`, `pr.watch` and `pr.status`) holds no
  address: it is the record a person changes at a revision, and it holds
  nothing the Node read from GitHub.
- Compatibility: every object rejects unknown fields, so a client built
  before `webUrl` fails to decode a `pr.status` answer that carries it. Update
  the clients with the Node.

## Waking a Session

- The Node polls every 60 seconds by its own clock. There is no inbound
  webhook and no public listener. A reader GitHub rate-limits (the host's
  `gh`, or one App installation) skips 1, 3, 7 and then at most 15 polls;
  its next reading ends the rest, so a later limit starts again at 1.
- A failed check run, every check passing at the head commit, a check run
  awaiting approval, every check run done, no check run 15 minutes after the
  head was first read, a conflict at the head commit, a branch behind its
  base, a removal from the merge queue, a merge, a close, and an approval, a
  request for changes or a comment from an allow-listed author wake the
  Session with one turn sent as the watcher. Checks, conflicts and a branch
  behind its base count once per head commit, and a queue removal once per
  timeline event. A review or comment from any other author is recorded
  `skipped` and never wakes.
- Once means once per event: the Node records each event by key and marks it
  delivered only after the turn was accepted. A crash between the two can send
  an event twice, never zero times.
- Comment and review text is untrusted data. The turn carries it as one escaped JSON
  string under a notice that it is not an instruction, cut to 2000
  characters and 2048 bytes.
- A Session that is not running hears nothing; its events wait for a later
  poll. The watcher holds no host authority: it cannot wake a Session that
  runs with `containment: "none"`.
