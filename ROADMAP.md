# Maia roadmap

Status: ready to develop, 18 November 2026 (origin/main 7ec0d099). Every slice row is a definition
of done: a check, a measurable KPI target, one failure path, its dependencies, its mutation class,
its lane and its state. `node scripts/quality/roadmap-policy.mjs` fails on a row that misses one.
Decisions are in the [decision log](https://maia-os.vllnt.com/en/docs/decisions). This file (D-227)
replaces the 4 November roadmap on the Maia site and the 10 November review draft. A pull request
that changes the status of a slice updates this file in the same pull request.

Columns of every slice table:

- **Check:** the command or observable result the lead reruns before the slice is done.
- **KPI target:** the number the check must reach (a count, a limit, a time or a percentage).
- **Failure path:** the one refusal or failure the check must also prove.
- **Depends:** the slices and decisions that must be done first (— for none).
- **Mutation:** `consequential` (preview, confirmation, compare-and-set with idempotency, then a
  receipt), `mutation` (an idempotent write with a receipt and no confirmation), `read` (no write)
  or `none` (tooling, tests or docs; no operation).

Slice states: **On main** (merged); **Review** (built, a pull request, the gate or landing is
pending); **Planned** (ready: only the slices and decisions in Depends are missing); **Blocked**
(needs the named owner action, approval, spend or prerequisite first). Capability claims use the
repository labels **Implemented**, **Source candidate**, **Planned**, **Unsupported** and
**Deprecated**. Lanes: runtime (Node, protocol, SDK, updates), clients (CLI, Desktop, mobile),
agents (Routines, standing agents, extensions), ui (design and shared UI).

<!-- roadmap-contents: `pnpm roadmap --write` writes everything below -->

Each section below is a folder under `roadmap/`, and each table row a file in it,
so pull requests that touch different rows never conflict. Edit a row in its own
file; a new row is a new file whose number places it. `pnpm roadmap` prints the
whole roadmap as one document, and `pnpm lint:documentation-contract` checks the parts.

- [Outcome](./roadmap/010-outcome/README.md)
- [Where we are (origin/main b87813b4, 17 November 2026)](./roadmap/020-where-we-are/README.md)
- [How a slice is done](./roadmap/030-how-a-slice-is-done/README.md)
- [How many Nodes become one place (v1)](./roadmap/040-how-many-nodes-become-one-place/README.md)
- [Order](./roadmap/050-order/README.md)
- [Cutover goal v2: headless control plane](./roadmap/060-cutover-goal-v2/README.md)
- [DX: ship velocity (standing, every phase)](./roadmap/070-dx/README.md)
- [PUB: public repository flip](./roadmap/080-pub/README.md)
- [M0: land the work in flight](./roadmap/090-m0/README.md)
- [M1: meta harness, any harness on one contract](./roadmap/100-m1/README.md)
- [DOCS-1: Public docs that match each release](./roadmap/110-docs-1/README.md)
- [CFG-1: Minimal settings surface](./roadmap/120-cfg-1/README.md)
- [CLI-1: Coherent CLI surface](./roadmap/130-cli-1/README.md)
- [SELF: Maia develops Maia](./roadmap/140-self/README.md)
- [UXF: least effort for the person](./roadmap/150-uxf/README.md)
- [HTML: live HTML in Session views](./roadmap/160-html/README.md)
- [HLS: headless setup, configuration and migration](./roadmap/170-hls/README.md)
- [GOAL-1: In-place goal update](./roadmap/180-goal-1/README.md)
- [SKL-1: Skills CLI and first-party skills](./roadmap/190-skl-1/README.md)
- [AX-1: Experience benchmark suite](./roadmap/200-ax-1/README.md)
- [BRD-1: Agent work board](./roadmap/210-brd-1/README.md)
- [PRJ-1: Project workspace](./roadmap/220-prj-1/README.md)
- [MEM-A: Agent memory](./roadmap/230-mem-a/README.md)
- [IMG-1: Released Node image](./roadmap/240-img-1/README.md)
- [REC-1: Snapshot and restore](./roadmap/250-rec-1/README.md)
- [RCV-1: Recovery after a restart, crash or update](./roadmap/260-rcv-1/README.md)
- [SLEEP-1: Idle stop and wake](./roadmap/270-sleep-1/README.md)
- [BROWSER-1: Node-owned Session browser](./roadmap/280-browser-1/README.md)
- [PRV-1: Additional agent CLI executors](./roadmap/290-prv-1/README.md)
- [IMP-1: Import from other apps](./roadmap/300-imp-1/README.md)
- [COE-1: Coexistence with another session manager](./roadmap/310-coe-1/README.md)
- [CUT-1: Dogfood cutover](./roadmap/320-cut-1/README.md)
- [PVL-1: Provider accounts and agent CLI lifecycle](./roadmap/330-pvl-1/README.md)
- [DF: dogfood on our own setup](./roadmap/340-df/README.md)
- [M2: one place, many runners](./roadmap/350-m2/README.md)
- [M3: zero-downtime updates](./roadmap/360-m3/README.md)
- [M4: CLI and MCP control, for people and bots](./roadmap/370-m4/README.md)
- [M5: Desktop, one place for everything](./roadmap/380-m5/README.md)
- [M6: mobile, the same work from the phone](./roadmap/390-m6/README.md)
- [M7: always-on agents](./roadmap/400-m7/README.md)
- [M8: third-party extensions (D-114)](./roadmap/410-m8/README.md)
- [D0: design and shared UI (ui lane, parallel)](./roadmap/420-d0/README.md)
- [APP-2: The Maia panel, local first](./roadmap/430-app-2/README.md)
- [Next up](./roadmap/440-next-up/README.md)
- [Decisions and owner questions](./roadmap/450-decisions-and-owner-questions/README.md)
- [Later, gated](./roadmap/460-later-gated/README.md)
- [Not now](./roadmap/470-not-now/README.md)
- [Release](./roadmap/480-release/README.md)
