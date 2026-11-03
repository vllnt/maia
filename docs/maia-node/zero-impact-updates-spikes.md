# Zero-impact updates: ZU0 spikes

**Status: evidence for [ZU1a](../../ROADMAP.md#zero-impact-updates--zu0zu3),
measured 2 November 2026 on one Linux host** (kernel 7.0, systemd 259, cgroup
v2, Landlock ABI 8, a user manager). The scripts in
[`scripts/update/spikes`](../../scripts/update/spikes) repeat both spikes with
the real process host, in transient `systemd-run --user` units with isolated
files, and clean up after themselves. The [contract](./zero-impact-updates.md)
depends on these answers.

```
scripts/update/spikes/build.sh /tmp/zu0-spikes
scripts/update/spikes/spike-a.sh /tmp/zu0-spikes
scripts/update/spikes/spike-b.sh /tmp/zu0-spikes
```

## Spike (a): does a helper outlive a Node restart, and is it reaped?

**Answer: no in the unit layout D-196 assumed; yes with the helpers in their
own unit.**

The stand-in "Node" is the host driver. It launches one target tree through
the real helper, then hands the helper's control writer and event reader to a
detached holder, so the only thing a restart removes is the driver itself.
That separates what systemd does from today's rule that a closed control pipe
ends the tree.

| Layout and event                                                                    | Result                                                                                                                                                                      |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One unit, `KillMode=process`, `Delegate=yes`, `DelegateSubgroup=node`: **restart**  | **No.** systemd keeps the processes, then the helper ends its own tree (`containment_lost`); the script compares the helper and target pid and start time before and after. |
| Same unit: **stop**                                                                 | Helper, reaper, holder and the whole target tree stay running with the unit `inactive`.                                                                                     |
| Same unit: **SIGKILL the helper** (the stand-in Node still runs)                    | **Yes.** The reaper killed the tree and removed its cgroup, as in the two-unit layout. A Node that is gone while the helper dies is not exercised.                          |
| Helper and holder in their own unit, the Node in another: **restart the Node unit** | **Yes.** All 7 processes keep pid, start time and cgroup.                                                                                                                   |
| Same: ask the holder to terminate over the control channel                          | Tree ended (`exit_signal=4`, cleanup proof `linux_cgroup_empty`), 0 processes, 0 tree cgroups.                                                                              |
| Same: **SIGKILL the helper** (the stand-in Node still runs)                         | **Yes.** The reaper killed the tree and removed its cgroup. A Node that is gone while the helper dies is not exercised.                                                     |
| Same: **stop the helper unit** with a live helper (`KillMode=control-group`)        | Nothing remains.                                                                                                                                                            |

Why the single unit fails: the journal shows systemd leaving the processes
alone (`Unit process … remains running after unit stopped`, then
`Found left-over process … Ignoring` on the next start). But the restart
rewrites the unit cgroup's `cgroup.subtree_control` from `cpu memory pids` to
empty, and it was not set again. The tree cgroup
loses its controllers, so the helper can no longer prove its limits and kills
the tree, the fail-closed behavior the process-host rules require. Listing
the controllers explicitly (`Delegate=cpu memory pids`) gives the same
result. The stop case shows a second problem: `KillMode=process` leaves
orphaned trees behind a stopped unit, and nothing owns them.

**Consequence for D-196 and ZU1a.** The planned change "a unit that no longer
kills children on restart" does not work as written. The design to build is
the one the gap analysis named as the fallback: **helpers run in their own
long-lived unit** (`KillMode=control-group`, delegated cgroup), the Node
talks to them over the helper socket, and a Node restart or update touches
only the Node's unit. The remote install path (`remote/host/unit.ts`) then
renders two units. An explicit drain stops the helper unit, which ends every
tree. [D-196](../decisions.md#d-196) (amended) and the ZU1a row adopt this
two-unit layout.

**Not covered:** the system-unit path CI uses when there is no user manager
(the cgroup rules are the same, but it was not run); other systemd versions;
a helper started in a transient scope instead of a sibling unit.

## Spike (b): can a contained target connect() to the helper control socket?

**Answer: not to an abstract socket; yes to a pathname socket.**

`spike-target` runs through the real helper and tries both sockets, which a
process outside the target's Landlock domain owns. An uncontained control run
reaches both. Every case ran with the same user, mode `0600` on the pathname
socket, and a deliberately inherited (non-`CLOEXEC`) listener descriptor.

| Containment                                                                         | pathname socket | abstract socket       | inherited descriptors |
| ----------------------------------------------------------------------------------- | --------------- | --------------------- | --------------------- |
| None (control)                                                                      | connects        | connects              | none                  |
| Hard containment, Maia's filesystem rules                                           | **connects**    | **refused** (`EPERM`) | none                  |
| Hard containment, vendor-sandbox mode (the Codex mode: no filesystem right handled) | **connects**    | **refused** (`EPERM`) | none                  |
| Maia's rules plus a read denial on the socket's directory (as for the runtime dir)  | **connects**    | **refused** (`EPERM`) | none                  |

The abstract socket is blocked by Landlock's abstract-socket scope, which the
helper sets for every target. A pathname socket is not: `connect()` needs
write permission on the socket file, which the same user has, and the helper's
Landlock rules do not handle it. A read denial does not change that, because
connecting is not a read. The helper closes inherited descriptors, so a leak
is not the route.

**Consequence for ZU1a.** The control socket must be an **abstract** socket
owned by a process outside every target's domain, and a connection must
present a lease token the Node recorded on the Session, since any process of
the same user outside a Landlock domain (a person's Terminal runs without one,
tier 4) can still connect. A pathname socket in a private directory is not a
barrier against a contained target. A newer Landlock right for pathname
sockets may close this; ABI 8 here has none, so it is untested.

**Not covered:** a kernel older than Linux 6.12 (no scoped containment; the
helper refuses to launch, so no contained target exists to test).

## Open items

- **CI system-unit path.** CI without a user manager uses `sudo systemd-run`
  system units. The cgroup rules are the same, but neither spike ran there.
- **Older kernels.** Without Landlock abstract-socket scope (below Linux
  6.12) the helper already refuses to launch, so no contained target exists.
  The default stays **fail closed**: such a Node reports containment
  unavailable and adopts nothing. A token-only path is not proven here and is
  not offered.
