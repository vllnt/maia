## M8: third-party extensions (D-114)

Bar: anyone can publish an extension; a person installs it with a preview and a confirmation, sees
what it may do, and disables, rolls back or archives it in one step. The design is
[Maia extensions](https://maia-os.vllnt.com/en/docs/maia-swarm/extensions): a digest-pinned package
of parts Maia already has, under seven contracts (provenance, compatibility, capability scoping,
confirmation, isolation, rollback, audit). Third-party code runs only as a tool server or a
sandboxed service whose own service account can never confirm. M8 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Open for the owner, from D-114: manifest format, where Maia's own extensions live, the signing
identity, the extension kit package, the directory's index repository, review staffing, ranking
and paid promotion.

