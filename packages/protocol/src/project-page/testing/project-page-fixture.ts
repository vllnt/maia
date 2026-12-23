export const at = "2026-12-03T10:00:00.000Z";
export const actor = {
  agent: "release-manager",
  parentChain: ["session_parent"],
  principal: { id: "local-user", kind: "person" },
  sessionId: "session_01",
} as const;
export const markdown = {
  body: { text: "Ships Pages v1." },
  id: "blk_intro",
  keeper: "person:local-user",
  purpose: "What this release contains.",
  revision: "2",
  type: "markdown",
} as const;
export const metric = {
  body: {
    freshness: "PT6H",
    measuredAt: at,
    source: "pr.status label release-blocker",
    unit: "issues",
    value: 3,
  },
  id: "blk_issues",
  keeper: "agent:release-manager",
  purpose: "Open release-blocking issues; the release ships at 0.",
  revision: "6",
  type: "metric",
} as const;
export const live = {
  body: { operation: "inbox.list", params: { state: "open" }, view: "inbox" },
  id: "blk_waiting",
  keeper: "node",
  purpose: "Sessions of this Project waiting for a person.",
  revision: "1",
  type: "live",
} as const;
export const page = {
  blocks: [markdown, metric, live],
  createdAt: at,
  id: "page_01",
  order: 1,
  projectId: "project_01",
  purpose: "Track readiness of the next release.",
  revision: "14",
  schemaVersion: "maia.page/v1",
  slug: "release",
  state: "active",
  structureRevision: "3",
  title: "Release",
  updatedAt: at,
  updatedBy: actor,
} as const;

export const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;
