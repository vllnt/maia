# Maia security policy

Status: pre-release. Only the current `main` revision receives security fixes;
source-candidate and canary packages carry no production support claim.

## Reporting

Do not disclose a suspected vulnerability, credential, transcript, artifact or
exploit in a public issue or discussion.

Report it through the repository's private report form: open the **Security**
tab and choose **Report a vulnerability**.

Repository collaborators create a private draft advisory under `vllnt/maia`
**Security -> Advisories**. Include the affected revision and component,
prerequisites, exact reproduction, impact, evidence with secrets removed and
any suggested mitigation. If the advisory channel is unavailable, contact a
repository owner through an existing private channel and ask only for a secure
reporting path until one is provided.

The first response target is three business days. Triage assigns severity,
affected versions and identities, containment owner, evidence hold, rotation
needs, fix and validation owners, and the disclosure decision. A response
target is not a remediation guarantee.

## Supported scope

In scope today: the local Maia Node, the `maia` CLI and its `maia mcp` server,
the Desktop app built from source, and Codex CLI and Claude Code executor
workers. Not yet supported or qualified: remote Node access and enrollment,
A2A ingress, external MCP ingress beyond the bot endpoint below, telemetry export, voice tool proposals and
any deployment beyond loopback and the private-network reach below. Do not
expose a Node outside `127.0.0.1` except through that reach.

## Guarantees today

- **Loopback by default.** The Node listens on `127.0.0.1`, checks the exact Host,
  rejects browser-origin requests and authenticates a bearer token before
  reading a request body. The token sits in an owner-only (`0600`) file in an
  owner-only (`0700`) profile directory and changes at every restart.
- **Private-network reach (D-230).** Off until a person previews and confirms
  one private IPv4 address (10/8, 100.64/10, 172.16/12 or 192.168/16) and an
  explicit port. That listener checks the exact Host, rejects browser-origin
  requests and accepts the operator's bearer or a pairing secret (below),
  before it reads a body; Session, coordinator and Invocation credentials fail
  there. The Node never binds a wildcard or public address. The transport is
  cleartext HTTP, for an encrypted overlay or a trusted segment only (D-238).
  An enabled setting persists and re-opens at every restart. A bind that fails
  to open leaves the Node on loopback. On the private-network listener, an observation
  upgrade whose subscribe frame has not yet authenticated holds one of four
  pending-handshake slots and no connection or observation slot; it takes
  those once its subscription authenticates, and its 5-second subscribe
  deadline frees the pending slot. A client connects to it through the
  SDK's `origin` option: the CLI reads it in test mode, and a paired client
  names it to `maia node pair redeem`. The client sends its bearer, code or
  credential before it checks the Node's identity, so a mistyped or reassigned
  address receives it; only the plain bearer and a pairing secret leave
  loopback, and a Session, coordinator or Invocation credential never does.
  The listener never serves access setup (pairing, principal and reach
  changes) or a request that carries a secret value in: a secret, a GitHub
  App key, a trigger's signing secret or a gateway key. Each such operation
  is `loopbackOnly` in the protocol registry, and a registry test fails a
  request whose schema holds a secret field without it (D-340).
- **Pairing and scoped credentials (N3).** A person on the Node runs
  `maia node pair --role <operator|reader>`; a preview, an explicit confirmation
  and a receipt mint one code that expires after 10 minutes and shows once, to
  that person. The client redeems it one time, from another machine through the
  reach listener, and receives a credential for one client ID and that role,
  valid for 90 days. The Node keeps SHA-256 digests of the code and the
  credential, never the values; no listing, receipt, event, log or error carries
  either, and `maia node pair redeem` reads the code from standard input and
  saves the credential to a new file (`0600`, in a directory no other user can
  write) that it never prints. A used or expired code, an expired credential and
  a revoked pairing fail with `authentication_failed` and the reason before any
  request runs. `maia node pair revoke <pairing-id>` revokes one pairing by its
  exact ID after a preview and confirmation. The reader role holds `node.status`
  and the read operations the protocol registry marks `paired`, except a read
  it marks `operatorOnly` (`project.discover`, which lists folders on the
  Node's disk), since a reader credential may be a bot's; the operator
  role holds every operation so marked, never pairing and reach changes, which
  come from loopback or over SSH. A paired credential opens the observation
  socket with `Authorization: Maia-Pairing` under the same role rule as a panel
  session (`observe.events` and `events.watch` as `events.read`;
  `session.attach` for the operator role alone, closed when the pairing expires
  or is revoked), and an operation the registry does not mark `paired`
  (such as `node.shutdown`, holds or execution commands) is refused to it until
  a decision marks it. A
  credential file is not yet in a keychain: the keychain-backed client store is
  a follow-up.
- **Bot principals and the remote MCP endpoint (B3, source candidate).** The
  loopback listener alone serves `/mcp`, over Streamable HTTP in the stateless
  `2026-07-28` revision; the reach listener answers 404. A person runs
  `maia principal add bot <name> --role <operator|reader>`; a preview, an
  explicit confirmation and a receipt create one bot and show its token once,
  to that person. The token is 256 bits from the Node's random source. The
  Node keeps its SHA-256 digest, never the value, and no listing, receipt,
  event, log or error carries it. Every call authenticates its own token
  against the store before the Node reads the body, comparing digests in
  constant time, so a token revoked between two calls fails the next one. An
  unknown, malformed, missing or revoked token, the operator's bearer, and a
  bot token beside a Session, coordinator or Invocation credential all fail
  with `authentication_failed`. A bot lists only the tools of its role. A tool
  that reads runs as the Node's operator and is not narrowed to a Project or
  Workspace yet. A tool that would change something never runs for a bot: it
  answers with a confirmation request for a person and holds no receipt, and a
  bot holds no confirmation grant. A batch and `subscriptions/listen` are
  refused, so a bot holds no stream open. Tokens do not expire;
  `maia principal revoke <principal-id>` ends one bot by its exact ID after a
  preview and confirmation.
- **Local web panel (APP-2.3r, source candidate).** The loopback listener alone
  serves `/panel/`; the reach listener refuses it. Its files carry a strict
  content policy (own origin, no inline script, no framing), `nosniff`, no
  referrer and `no-store` (content-hashed files are immutable), and a path
  outside the build is refused. `maia panel open` previews and confirms an
  operator pairing, then hands the browser opener the bare `/panel/` address:
  a process argument is readable by every local user, so the one-use code
  never goes there. The command prints the sign-in address,
  `/panel/#code=<code>`, once to its own standard output (text and `--json`);
  the code rides in the fragment, which no request carries. A captured or
  redirected output keeps the code until it is redeemed or expires after 10
  minutes. The page trades the code once, from its own origin and Host, for
  two secrets: an HttpOnly,
  SameSite=Strict cookie scoped to `/panel/` and a value it sends in a header.
  Every panel request needs both, its own Origin and the exact Host. The Node
  keeps one SHA-256 digest of the pair in the pairing's row, so the session
  survives a restart and lasts at most 12 hours. Operations run at
  `/panel/api/operations` with the operator role's gate; the existing operation
  path still refuses every browser request. The observation stream opens with
  a one-use ticket valid for 30 seconds, and each stream it opens follows the
  role rule of the read that serves its data: the journal streams that of
  `events.read`, which a reader holds, and a Session's live items
  (`session.attach`), which no paired read serves, the operator role's alone.
  A cursor belongs to the principal
  that read it: the panel session's own or the operator's bearer, and resuming
  another principal's cursor answers a reset with `principal_changed`. Signing out or revoking the pairing
  ends the session and closes its streams. `--node` is not supported yet.
  Reaching the panel from a browser on another machine is off by default.
  `node.panel_origin` in `config.toml` names one `https` origin (no user, path,
  query or fragment; an invalid value stops the Node at start). Behind an HTTPS
  reverse proxy that forwards the browser's own Host and Origin, the loopback
  listener's `/panel/` routes then admit a request whose Host and Origin are
  both that origin, or both the loopback address, byte for byte against the
  origin's lower-case form; a mixed pair, another port, subdomain, suffix, case
  or trailing dot, and an `http://` origin are refused. The socket must still
  be the loopback listener, `X-Forwarded-*` and `Forwarded` are never read, the
  private-network listener still serves no panel, and the operation API, the
  observation socket and the triggers keep their own guard. A request through
  the configured origin may read operator-visible state, within its role, but
  is refused every operation the registry marks `loopbackOnly` whose risk is
  not `read` before it runs; the Node's own origin alone runs those actions.
  The private-network listener refuses every `loopbackOnly` operation. A
  sign-in through
  the configured origin sets the cookie with `Secure`, and sign-out clears it
  the same way. Use a dedicated hostname for the panel: the session cookie is
  scoped to the host, not the port, so another service on the same hostname
  could receive it. `maia panel open --origin <url>` checks the origin the same
  way, prints that origin's one-time link and opens no local browser; a Node
  with another origin, or none, refuses the sign-in.
- **Credentials.** Model-provider credentials live in `$MAIA_HOME/auth.json`;
  the Node accepts that file only as an owner-only regular file (`0600`, no
  symbolic link, one hard link). Worker-account credentials stay in the vendor
  CLI's own config root; Maia never reads them. `maia login` never accepts an
  API key as a command argument.
- **Workers.** Executor Sessions run only a human-approved executable whose
  path and SHA-256 were recorded. A reading worker reads its worktree: Codex
  under Maia's read-only permission profile, Claude Code with Read, Grep and
  Glob. A coding worker also edits files and runs commands: Codex under
  Maia's write profile, which adds write grants for the worktree and its own
  cache, also its commands' `TMPDIR`; both Codex profiles deny the shared
  `/tmp`; Claude Code with Edit, Write, NotebookEdit and Bash. Claude's Bash
  runs only inside Claude's sandbox (unsandboxed commands refused, home and
  Node private root unreadable); a guard checks the paths of Claude's file
  tools, refuses the Node private root even inside the worktree, and a path
  outside the worktree needs a person's yes (Git metadata never). The Claude
  sandbox denies writes there too. A Claude or Codex worker whose worktree
  or start folder is not an existing folder the Node can resolve, is the
  Node private root or another Node-private folder, or lies in one, does
  not start; the Node compares folders by device and inode, checks them
  again right before each spawn and launches with the folder it checked.
  A path or private folder the Node cannot resolve (a loop of links, a
  folder it may not search) fails closed. Both Codex profiles deny the Node
  private root and the shared temporary folder where they lie, and a sandboxed Codex worker's worktree and
  start folder, as named and as the operating system spells them, and every
  folder above them are untrusted, so a repository's own Codex config never
  applies, whatever trust the person's config gives. Worker commands get no network. Neither harness loads user MCP
  servers or, for Claude Code, settings and hooks; a coding worker gets only
  Maia's worker MCP, which runs outside the tool sandbox with the Session
  credential. Reading workers never ask for approval. A coding Claude worker
  asks a person about paths outside its worktree and its questions; a coding
  Codex worker asks only questions, and Codex refuses escalations itself.
  On Linux, workers run under the cgroup v2 process host
  with Landlock, and launch fails closed without it; a Codex tree keeps
  Landlock's scoping but not its filesystem rules, which Codex's own
  bubblewrap sandbox replaces for the commands it runs; the app-server, the
  worker MCP server and anything Codex runs outside bubblewrap are trusted
  not to touch the cgroups of their own or other trees (D-110).
- **Coordinator surface.** `maia mcp` exposes no account changes, executable
  approval, confirmations or interaction answers. Of the human-only
  operations it exposes only `turn.send`, and `approval_respond`, which the
  Node refuses unless a person granted the Project's coordinators the answer
  (D-199, default none; `headless_approvals = "off"` under `[node]` in
  `config.toml` ignores every grant). A coordinator tool that changes a
  Session names it in the protocol registry (`sessionId` or `turnId`), and
  the Node refuses each such tool, a native command included, when that
  Session has host authority (D-340). The coordinator mark is self-asserted,
  so the grant constrains only correctly identified requests.
- **Mutations.** Connection and integration changes require an authenticated
  operator without an Invocation attachment, an expected revision or command
  ID, and a receipt.
- **Voice.** Maia stores no raw audio. The renderer gets a 60-second Gateway
  client token, never the Gateway key.

## Known limits

- No managed secret store yet ([secrets](https://maia-os.vllnt.com/en/docs/providers/architecture#secrets)):
  `auth.json` is plain JSON protected by file mode; on macOS the Pi RPC
  worker path writes a per-Session copy of a leased OAuth credential that is
  not removed afterwards; `maia agent login` writes `auth.json` without Maia's
  key checks; Desktop voice reads the gateway key from `auth.json` (and from no
  environment variable) without the Node's file checks.
- Claude's file tools run in the Claude process, outside its sandbox: a link
  swapped in between the guard's check and the write can escape the
  worktree. Claude's Bash reads are a deny list, so `/tmp`, `/opt` and `/srv`
  stay readable; Codex's reads are an allow list that also covers a few
  system paths ([vendor executors](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors)).
- Containment bounds a worker's process tree, not its OS user. Separate
  prompts, Sessions, processes or worktrees are not full isolation between
  coordinator owners ([Node isolation](https://maia-os.vllnt.com/en/docs/maia-node/architecture#coordinator-owner-isolation)).
- Session-bound worker credentials and guards (S18) and holds of one exact
  Project or account (S20) are source candidates, not qualified releases. Node
  and capability holds, `capability.revoke` and remote authentication
  (MN0–MN1) are planned, not built.
- Not yet built for enterprise use: SSO, MFA and multiple users; a
  tamper-evident audit log; encryption at rest; signed releases and updates;
  a public reporting channel. The
  [enterprise readiness plan](https://maia-os.vllnt.com/en/docs/enterprise-readiness) lists every gap.

The threat boundaries, secret handling, kill switches, backup and incident
runbooks are in [operations](https://maia-os.vllnt.com/en/docs/operations); credentials and sign-in
are in [providers](https://maia-os.vllnt.com/en/docs/providers/architecture).

## Handling a report

1. Preserve immutable evidence and suspend destructive retention for the exact
   affected scope.
2. Revoke the exact Connection, peer, device, Node, Project or capability;
   never use an unresolved broad target.
3. Fence active assignments and reconcile in-flight external effects before
   retrying work.
4. Rotate compromised credentials and keys through their owning backend; never
   copy old secrets into diagnostic files.
5. Reproduce on an isolated fixture, add a failing test at the lowest useful
   boundary, make the smallest fix and run the affected fault and contract
   tests.
6. Validate recovery and rollback before restoring the capability.
7. Disclose only after affected users can remediate.

## Out of scope

Reports that rely only on a documented pre-release non-goal are not
vulnerabilities unless they show a boundary escape, authority bypass, secret
exposure, cross-scope access, evidence loss or a misleading security claim.
Social engineering, denial of service against third-party providers, and
testing infrastructure the reporter does not own or is not authorized to test
are prohibited.
