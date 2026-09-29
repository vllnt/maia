# Maia security policy

## Status and supported versions

Maia is pre-release software. Only the current `main` revision is eligible for
security fixes; source-candidate and canary packages are not production support
claims. Remote Node enrollment, A2A ingress, external executors, voice tool
proposals, and telemetry export remain unqualified until their documented
security and release gates pass.

## Reporting

Do not disclose a suspected vulnerability, credential, transcript, artifact,
or exploit in a public issue or discussion.

Repository collaborators should create a private draft advisory under
`maiaos/maiaos` **Security -> Advisories**. Include the affected revision and
component, prerequisites, exact reproduction, impact, evidence with secrets
removed, and any suggested mitigation. If the advisory channel is unavailable,
contact a repository owner through an existing private channel and share only a
request for a secure reporting path until one is provided.

The initial response target is three business days. Triage assigns severity,
affected versions and identities, containment owner, evidence-retention hold,
rotation requirements, fix owner, validation owner, and disclosure decision.
No response-time target is a remediation guarantee.

## Security invariants

- The Maia server is the durable authority; clients, prompts, workers, peers,
  providers, repositories, and telemetry exports are untrusted inputs.
- Consequential mutations use exact targets, preview, authenticated
  confirmation, compare-and-set, idempotency, and durable receipts.
- Secrets are never stored in Project configuration, argv, environment, logs,
  traces, receipts, artifacts, prompts, crash reports, or backups.
- Managed execution fails closed without a qualified containment profile.
- Coordinator ownership is a target security boundary: Maia sees its admitted
  Workspace directory/summaries; a Workspace sees only its own Projects; a Project
  cannot discover siblings. Human or system-service grants are not inherited by
  brains. Cross-owner work is parent-mediated with explicit disclosure rights,
  not direct sibling bridges. See the [ownership contract](./docs/maia-swarm/architecture.md#coordinator-ownership-and-visibility).
- Scope filtering precedes catalogs, search, graph traversal, counts, pagination,
  error/audit projection, model export and cache reuse. Separate histories, tool
  projections, provider contexts and credentials are required. Jev judgments
  cannot widen scope, confirm a mutation or certify execution.
- Distinct prompts, Sessions, processes or worktrees are not full isolation.
  [Node isolation](./docs/maia-node/architecture.md#coordinator-owner-isolation)
  remains unqualified until owner-disclosure and exact OS containment gates pass.
- Loopback is the default bind; tailnet reachability still requires Maia mTLS,
  authentication, authorization, revision, and revocation checks.
- Every authoritative lifecycle edge has required redacted evidence. Missing or
  corrupt evidence blocks consequential admission.
- Applications and processors stream only through Node-owned authorized
  projections. Workers/providers never expose client sockets; cursors are bound
  to actor, device, filter, policy revision, Node epoch, and expiry.
- Raw voice audio, hidden model reasoning, and policy-forbidden content are not
  retained as observability data.

The detailed threat boundaries, secret ceremonies, incident runbooks, fault
matrix, backup/restore rules, and capability kill switches are normative in
[`docs/operations.md`](./docs/operations.md). Domain-specific rules are in the
[Agent](./docs/maia-agent/architecture.md),
[Node](./docs/maia-node/architecture.md),
[Swarm](./docs/maia-swarm/architecture.md), and
[provider/voice](./docs/providers/architecture.md) architectures.

## Handling a report

1. Preserve immutable evidence and suspend destructive retention for the exact
   affected scope.
2. Revoke the exact Connection, peer, device, Node, Project, or capability;
   never use an unresolved broad target.
3. Fence active assignments and reconcile in-flight external effects before
   retrying work.
4. Rotate compromised credentials and signing/encryption keys through their
   owning backend; do not copy old secrets into diagnostic files.
5. Reproduce on an isolated fixture, add a failing test at the lowest useful
   boundary, implement the smallest fix, and run the complete affected fault
   and contract matrix.
6. Produce a signed release-evidence bundle and validate recovery/rollback
   before restoring capability.
7. Coordinate disclosure only after affected users can remediate.

## Out of scope

Reports that rely solely on an explicitly documented pre-release non-goal are
not vulnerabilities unless they demonstrate a boundary escape, authority
bypass, secret exposure, cross-scope access, evidence loss, or a misleading
security claim. Social engineering, denial of service against third-party
providers, and testing infrastructure not owned or explicitly authorized by
the reporter are prohibited.
