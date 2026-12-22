import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * One list row for every list (owner, 7 Dec: "make it consistent and
 * listing consistent across entire UIs"): a list renders each row with
 * `ListRowBody` inside its own link, button or tree item, gives that element
 * `listRowClass`, and heads its groups with `ListGroupHeading`, all from
 * `src/rows`. These checks fail on the ways that rule breaks: a list view
 * that draws its own row, or a row height or group heading height set
 * outside `src/rows`.
 */
const WEB = join(import.meta.dirname, "../..");
const SOURCE = /\.(?:ts|tsx)$/u;
const TEST = /\.test\.(?:ts|tsx)$/u;

const webPath = (path: string) => relative(WEB, path).split(sep).join("/");

const sources = () =>
  readdirSync(join(WEB, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => SOURCE.test(path) && !TEST.test(path))
    .map(webPath);

const read = (path: string) => readFileSync(join(WEB, path), "utf8");

/** The list views that render the shared row. A list view joins it, never leaves it. */
const SHARED = [
  "src/preview-shell/agents/tabs/table.tsx",
  "src/preview-shell/dock/project/section/agents.tsx",
  "src/preview-shell/goals/items/items.tsx",
  "src/preview-shell/inbox/queue/running.tsx",
  "src/preview-shell/inbox/queue/view.tsx",
  "src/preview-shell/sessions-panel/sessions-groups/session-row-item.tsx",
];

/**
 * List views that still draw their own rows, each to move to the shared
 * row. The list may shrink, never grow: a new list renders the shared row
 * from its first commit.
 */
const PENDING = [
  "src/preview-shell/agents/tabs/section.tsx",
  "src/preview-shell/conversation/commands/menu.tsx",
  "src/preview-shell/dock/project/routines/routines.tsx",
  "src/preview-shell/goals/detail/workspace-goals.tsx",
  "src/preview-shell/launcher/launcher.tsx",
  "src/preview-shell/mentions/model/menu.tsx",
  "src/preview-shell/project-github/rows.tsx",
  "src/preview-shell/rail/agent-row/agent-row.tsx",
  "src/preview-shell/rail/agent-row/projects.tsx",
  "src/preview-shell/routines/store/list.tsx",
  "src/preview-shell/settings/machines/fleet-health/list.tsx",
  "src/preview-shell/topbar/model/bell.tsx",
  "src/preview-shell/workspace-home/list/row.tsx",
  "src/sidebar/projects-section.tsx",
  "src/threads/list.tsx",
];

/** The heights the row and the group heading own. */
const ROW_TOKENS = [
  "--shell-row-h)",
  "--shell-thread-row-h)",
  "--shell-thread-group-head-h)",
];

/**
 * Files that still set a row or group heading height themselves. The list
 * may shrink, never grow. `dock/project/section.tsx` heads Home's sections
 * ("AGENTS 0"), which UI-AUDIT slice 1 owns.
 */
const TOKEN_PENDING = new Set([
  "src/preview-shell/agents/tabs/section.tsx",
  "src/preview-shell/dock/project/routines/routines.tsx",
  "src/preview-shell/dock/project/section/section.tsx",
  "src/preview-shell/goals/detail/workspace-goals.tsx",
]);

const FIX =
  "Render each row with ListRowBody inside your link or button and give that element listRowClass(), both from src/rows";

const rendersSharedRow = (path: string) => {
  const text = read(path);
  return text.includes("ListRowBody") && /from "[./]+rows"/u.test(text);
};

describe("one list row for every list", () => {
  it("renders the shared row in every list view that joined it", () => {
    const own = SHARED.filter((path) => !rendersSharedRow(path));
    expect(own, `${FIX}; no ad hoc row markup`).toEqual([]);
  });

  it("sets row and group heading heights in src/rows alone", () => {
    const setting = sources().filter(
      (path) =>
        !path.startsWith("src/rows/") &&
        ROW_TOKENS.some((token) => read(path).includes(token)),
    );
    expect(
      setting.filter((path) => !TOKEN_PENDING.has(path)),
      `${FIX}, and head a group with ListGroupHeading: src/rows owns ${ROW_TOKENS.join(", ")}`,
    ).toEqual([]);
    expect(
      [...TOKEN_PENDING].filter((path) => !setting.includes(path)),
      "Remove these from TOKEN_PENDING: they no longer set a row height",
    ).toEqual([]);
  });

  it("keeps the pending list honest: every entry exists and still draws its own rows", () => {
    expect(
      PENDING.filter((path) => !existsSync(join(WEB, path))),
      "Remove these from PENDING: the files are gone",
    ).toEqual([]);
    expect(
      PENDING.filter(rendersSharedRow),
      "Move these from PENDING to SHARED: they render the shared row",
    ).toEqual([]);
    expect(PENDING.filter((path) => SHARED.includes(path))).toEqual([]);
  });

  // Lower each count as a list moves, so a moved list's place stays empty.
  it("only shrinks the baselines", () => {
    const grown =
      "A new list renders the shared row from its first commit: move it to ListRowBody rather than into a baseline";
    expect(PENDING.length, grown).toBe(15);
    expect(TOKEN_PENDING.size, grown).toBe(4);
  });
});
