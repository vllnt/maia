/**
 * The user flows that "100% e2e" counts: flows passed / flows registered,
 * per host and viewport
 * (`pnpm --filter @maiaos/web flows:report <playwright-json>`).
 *
 * The list comes from the product, not from the tests: every Route kind in
 * `src/preview-shell/frame/routes/address/address.ts` and every `live` operation in
 * `src/surface/placements.generated.json` sits in at least one flow, and the
 * `userFlow` ids are the owner's review page (F1 sign-in to F13 edge states).
 * `flows.test.ts` holds the rules: each flow has a runnable test tagged
 * `@flow:<id>` or an `UNCOVERED` entry with its reason, and `UNCOVERED`
 * never grows. Removing a flow is a reviewed diff in `registry/`.
 *
 * A flow names Route kinds, never the URL's shape. The flows named "Older
 * pages" run on `/sessions` and `/updates`, which sit outside the shell's
 * Route, so they name no Route kind.
 *
 * The flows sit in `registry/`, one file for each run of the owner's review
 * sections, beside the types and builders they share (`registry/flow.ts`).
 * This file keeps their order and holds `UNCOVERED`.
 */

import { EDGES } from "./registry/edges.ts";
import type { Flow } from "./registry/flow.ts";
import { PROJECT } from "./registry/project.ts";
import { SESSION } from "./registry/session.ts";
import { SETTINGS } from "./registry/settings.ts";
import { START } from "./registry/start.ts";

export type { Flow, Host, RouteKind, Viewport } from "./registry/flow.ts";

export const FLOWS: readonly Flow[] = [
  ...START,
  ...SESSION,
  ...PROJECT,
  ...SETTINGS,
  ...EDGES,
];

/**
 * Flows with no runnable test yet, each with its reason. A flow leaves when
 * a test tagged with it runs; `flows.test.ts` fails on an entry whose flow
 * has a runnable test and on a list that grew.
 */
export const UNCOVERED: Readonly<Record<string, string>> = {
  ["agent-change"]: "No spec changes an Agent's configuration yet.",
  ["customise"]: "No spec opens Customise yet.",
  ["goal-change"]:
    "goals.spec focuses the New goal line but creates, assigns, claims or reopens no goal.",
  ["host-node-starting"]: "host seam DW5 pending",
  ["host-permission-refused"]: "host seam DW5 pending",
  ["host-sheet-declined"]: "host seam DW5 pending",
  ["machine-update"]:
    "settings.spec renders the Machines section; no spec opens a machine or updates its Node.",
  ["project-settings-change"]:
    "No spec changes a Project's instructions or removes its knowledge.",
  ["review-changes"]:
    "No spec yet: it needs a seeded Session with a worktree and a diff.",
  ["review-comments"]:
    "No spec yet: it needs a seeded Session with a worktree and a diff.",
  ["routine-control"]:
    "No spec pauses, resumes, runs or disables a Routine yet.",
  ["skills-sync"]: "No spec syncs Skills yet.",
  ["terminal-input"]:
    "dock.spec moves the Terminal pane but takes no control and types nothing.",
  ["usage-stats"]:
    "usage.spec covers the older pages' meters; no shell spec reads the usage stats.",
  ["webhooks-change"]: "No spec adds or changes a webhook yet.",
};
