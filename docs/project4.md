# Maia Cloud

Status: proposal, pending the owner's approval of the hosted product
([D-115](./decisions.md#d-115)). The
[roadmap](../ROADMAP.md#project4--mc0mc3) owns order and entry conditions.
The managed service's control plane, tenancy, operator access and
compliance plans live in the private `vllnt/project4` repository.

Maia Cloud is one product with three ways to run it: self-hosted and
self-managed, self-hosted and managed by Maia, or fully managed. What this
repository guarantees for it:

- **One product, no fork.** Every mode runs the released Node, CLI and
  Desktop from the [release channels](./release.md). The cloud adds no
  operation, no cloud-only feature and no private build.
- **Open Node first.** Anything the cloud needs ships here first: server
  setup (S58), updates (RL4–RL6), pools (MN4), backups (S63), pause and
  resume (S70), organizations (ORG1–ORG7) and product controls (E2).
- **One Control Node per organization.** The Node is the single durable
  writer (D-002), so tenants never share a Node or a database.
- **No lock-in.** A managed tenant can export at any time and restore on a
  self-hosted Node with the same state digest (S63).
- **Self-hosters need nothing else.** Self-managed deployment recipes (MC1)
  live in this repository; `vllnt/project4` consumes only released
  artifacts and public SDK operations.
