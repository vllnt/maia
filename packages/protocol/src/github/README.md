# GitHub protocol

Source candidate for GitHub App Connections and the pull requests a Session
watches (`P1-33 PR1`). Maia reads GitHub; it never writes to it. The harness
and the Node's existing git login commit, push and open pull requests.

## Operations

| Method                     | Kind     | Exposure | Receipt |
| -------------------------- | -------- | -------- | ------- |
| `connection.github.create` | mutation | CLI only | yes     |
| `connection.github.show`   | read     | CLI only | no      |
| `connection.github.revoke` | mutation | CLI only | yes     |
| `pr.link`                  | mutation | CLI only | yes     |
| `pr.status`                | read     | CLI only | no      |
| `pr.watch`                 | mutation | CLI only | yes     |

No operation opens, pushes, merges or comments. Only an authenticated operator
without an Invocation attachment may call these operations.

## Connection

- A GitHub Connection names one App installation: `appId`, `installationId`
  and a lower-case `name`. Its first revision is `1`; `revoke` advances it by
  one and the state becomes `revoked`. A revoked Connection polls nothing.
- The App's private key travels once, in `connection.github.create`, as a PEM
  block of at most 4096 characters. The Node keeps it in its secret store as
  base64url PKCS#8 (RSA, 2048 bits or more) and never returns, logs or
  journals it. `keyCustody` says what the call did with the key: `stored` it,
  or `kept` the key already in custody for that Connection, which a retry of
  the same command finds and never replaces.

## Link and watch

- `pr.link` binds one Session to one pull request (`owner/name` and a number)
  through one Connection. A Session links at most 5 pull requests. A new link
  is not watching and names no author.
- `pr.watch` turns watching on or off at an exact revision and replaces the
  allow-list of comment authors (at most 20 logins, case-insensitive). The Node
  polls at most 20 watched links.
- `pr.status` shows, per link, what the Node last read, why the last poll
  failed (`not_found`, `rate_limited`, `unauthorized`, `unavailable`) and how
  many events woke the Session (`delivered`) or did not (`skipped`).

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
  webhook and no public listener.
- A failed check run, a conflict at the head commit, and a comment from an
  allow-listed author wake the Session with one turn sent as the watcher.
  A comment from any other author is recorded `skipped` and never wakes.
- Once means once per event: the Node records each event by key and marks it
  delivered only after the turn was accepted. A crash between the two can send
  an event twice, never zero times.
- Comment text is untrusted data. The turn carries it as one escaped JSON
  string under a notice that it is not an instruction, cut to 2000
  characters and 2048 bytes.
- A Session that is not running hears nothing; its events wait for a later
  poll. The watcher holds no host authority: it cannot wake a Session that
  runs with `containment: "none"`.
