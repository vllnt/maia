import type { MaiaFeatureOperationMethod } from "../feature/index.js";

/** The shell's slots: the places a layout fills with a spec. */
const SLOTS = [
  "navigation.page",
  "page.section",
  "panel.session",
  "panel.task",
  "home.widget",
  "preview.inline",
  "palette.command",
  "session.row-action",
  "composer.chip",
  "settings.page",
] as const;

/**
 * What every catalog component declares. Each operation id names a
 * registered operation; each prop lists the values it takes; `slots` lists
 * the slots the component may fill as a spec's root; a component that
 * sits inside another fills none.
 */
type UiSpecComponentShape = {
  readonly actions: readonly MaiaFeatureOperationMethod[];
  readonly children: readonly string[];
  readonly props: Readonly<Record<string, readonly string[]>>;
  readonly queries: readonly MaiaFeatureOperationMethod[];
  readonly slots: readonly (typeof SLOTS)[number][];
};

/**
 * The UI spec component catalog: the static, versioned list of shell slots,
 * the components a spec may name by key, and the bounds every spec stays
 * within. A component lists the child components it holds, its props, the
 * read operations its query may bind, the operations its actions may run
 * and the slots it may fill. Version 1 holds the components the Tasks board
 * needs; the catalog grows by named request.
 */
export const UI_SPEC_CATALOG = {
  components: {
    ["TaskBoard"]: {
      actions: ["board.task.create"],
      children: ["TaskLane"],
      props: {},
      queries: ["board.task.list"],
      slots: ["navigation.page", "page.section"],
    },
    ["TaskLane"]: {
      actions: [
        "board.task.assign",
        "board.task.cancel",
        "board.task.reopen",
        "board.task.update",
      ],
      children: [],
      props: {
        lane: [
          "triage",
          "backlog",
          "in-progress",
          "in-review",
          "done",
          "cancelled",
        ],
      },
      queries: [],
      slots: [],
    },
  },
  limits: { maxChildren: 16, maxDepth: 8, maxElements: 64 },
  slots: SLOTS,
  version: "maia.ui-spec.catalog/v1",
} as const satisfies {
  readonly components: Readonly<Record<string, UiSpecComponentShape>>;
  readonly limits: Readonly<Record<string, number>>;
  readonly slots: readonly string[];
  readonly version: string;
};

/**
 * SHA-256 of `JSON.stringify(UI_SPEC_CATALOG)`. A catalog change bumps the
 * version; the catalog test recomputes this digest.
 */
export const UI_SPEC_CATALOG_DIGEST =
  "sha256:9815be5264fe12df9f0bbed3f20b6afb62a85b1d9e246cc77c1a67e4852524c9";
