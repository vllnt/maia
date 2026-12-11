import type { MaiaFeatureOperationMethod } from "../feature/index.js";

/** What every catalog component declares; each operation id names a registered operation. */
type UiSpecComponentShape = {
  readonly actions: readonly MaiaFeatureOperationMethod[];
  readonly children: readonly string[];
  readonly name: string;
  readonly queries: readonly MaiaFeatureOperationMethod[];
};

/**
 * The UI spec component catalog: the static, versioned list of shell slots,
 * the components a spec may name, and the bounds every spec stays within.
 * A component lists the child components it holds, the read operations its
 * query may bind and the operations its actions may run. Version 1 holds the
 * components the Tasks board needs; the catalog grows by named request.
 */
export const UI_SPEC_CATALOG = {
  components: [
    {
      actions: ["board.task.create"],
      children: ["TaskLane"],
      name: "TaskBoard",
      queries: ["board.task.list"],
    },
    {
      actions: [
        "board.task.assign",
        "board.task.cancel",
        "board.task.reopen",
        "board.task.update",
      ],
      children: [],
      name: "TaskLane",
      queries: [],
    },
  ],
  limits: { maxChildren: 16, maxDepth: 8, maxElements: 64 },
  slots: [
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
  ],
  version: "maia.ui-spec.catalog/v1",
} as const satisfies {
  readonly components: readonly UiSpecComponentShape[];
  readonly limits: Readonly<Record<string, number>>;
  readonly slots: readonly string[];
  readonly version: string;
};

/**
 * SHA-256 of `JSON.stringify(UI_SPEC_CATALOG)`. A catalog change bumps the
 * version; the catalog test recomputes this digest.
 */
export const UI_SPEC_CATALOG_DIGEST =
  "sha256:4572b457bd5a855d58361fe26075c752a5b0c071acfacf76e78ad97abab956aa";
