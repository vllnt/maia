## Where we are (origin/main b87813b4, 17 November 2026)

<!-- prettier-ignore -->
| Area | Today | Biggest gap |
|---|---|---|

Almost everything is a **source candidate**: the code is on main and qualification is pending;
nothing becomes **Implemented** before it passes the release gates. Landed since the 10 November
draft: #304 to #310; #302 and #303 landed on 9 and 10 November.

The figures and the gap column above are the 17 November reading. Rows merged since then, each
`On main` in its slice table below, close these gaps as source candidates: the written exemption
path (C1), steer and fork (H1b, S6, S7), the executor registry (H1a), pairing and the placement
choice (N3, N4), the remote MCP endpoint and bot principals (B3), inbound triggers (B5), the
inbox (IN1) and the fleet events for approvals, inbox items and Node health (N5). An update no
longer needs an idle Node: a kept Terminal's program survives a Node restart, while a harness
Session's worker ends with the Node and the cut Session resumes by its ID with a note (ZU1a, ZU1d;
no harness helper is adopted, ZU1a-4), and a Node that stays busy is restarted at a cap (ZU1b).
The slice tables hold the current state of each row.

Refresh the figures with `node scripts/quality/registry-parity.mjs` (CLI), the built
`@maiaos/protocol` (`LOCAL_NODE_REQUEST_METHODS`, `MAIA_FEATURE_OPERATIONS`, `HOOK_EVENT_KINDS`),
`DESKTOP_NODE_METHODS` (`apps/desktop/src-tauri/src/node_methods.rs`), `gh run list --workflow
publish.yml` and `npm view @maiaos/cli dist-tags`.

