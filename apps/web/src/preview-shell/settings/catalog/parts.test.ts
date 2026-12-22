import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * `parts.tsx` picks every status colour, from a status tone. Any other
 * source that names a status token (`--status-done`,
 * `--status-needs-you`, `--status-failed`, `--status-failed-text`,
 * `--status-ring`, `--success`, `--warning`, `--destructive`) or a raw
 * Tailwind status hue picks a colour by hand. Blue `--status-unread` is the
 * unread mark, not a status, and stays free.
 */
const PICK =
  /var\(--status-(?:done|needs-you|failed|failed-text|ring)\)|var\(--(?:success|warning|destructive)\)|\b(?:text|bg|border|fill|stroke|ring|outline|decoration|from|to|via)-(?:success|warning|destructive|red|green|yellow|amber|emerald|lime|orange)(?:-\d{2,3})?\b/gu;

/**
 * Sources that still pick status colours by hand, with the count of picks
 * in each. The list shrinks: move a source to `StatusChip` or `TONE_TEXT`,
 * then lower or drop its entry; never add one.
 */
const BASELINE: ReadonlyMap<string, number> = new Map([
  ["preview-shell/agents/model/form.tsx", 1],
  ["preview-shell/agents/model/parts.tsx", 2],
  ["preview-shell/attention/changes/recap.tsx", 2],
  ["preview-shell/conversation/answer/card/rows.tsx", 1],
  ["preview-shell/conversation/composer/parts/parts.tsx", 1],
  ["preview-shell/conversation/goal-bar/goal-mark.tsx", 5],
  ["preview-shell/conversation/marks/machine-dot.tsx", 2],
  ["preview-shell/conversation/picker/columns/picker.tsx", 3],
  ["preview-shell/conversation/transcript/step/messages.tsx", 1],
  ["preview-shell/conversation/transcript/step/notice.tsx", 2],
  ["preview-shell/conversation/view/read-notice.tsx", 1],
  ["preview-shell/customize/host/widget-slot.tsx", 4],
  ["preview-shell/customize/use-customize/panel.tsx", 5],
  ["preview-shell/dock/browser/tabs.tsx", 5],
  ["preview-shell/dock/panes/changes/file.tsx", 2],
  ["preview-shell/dock/panes/changes/lines.tsx", 2],
  ["preview-shell/dock/panes/styles/classes.ts", 6],
  ["preview-shell/dock/panes/terminal-slot/logs.tsx", 2],
  ["preview-shell/dock/panes/terminal-slot/terminal.tsx", 1],
  ["preview-shell/frame/source/source.tsx", 1],
  ["preview-shell/goals/detail/project-goals.tsx", 1],
  ["preview-shell/goals/items/items.tsx", 7],
  ["preview-shell/goals/items/toolbar.tsx", 4],
  ["preview-shell/people/model/avatar.tsx", 2],
  ["preview-shell/project-settings/model/parts.tsx", 1],
  ["preview-shell/rail/agent-row/agent-row.tsx", 2],
  ["preview-shell/rail/state/marks.tsx", 4],
  ["preview-shell/requests/peek.tsx", 1],
  ["preview-shell/review/badge.tsx", 5],
  ["preview-shell/review/chips.tsx", 2],
  ["preview-shell/sessions-panel/running-jobs/inline-answer.tsx", 1],
  ["preview-shell/sessions-panel/sessions-groups/sessions-groups.tsx", 3],
  ["preview-shell/settings/access/members/invite.tsx", 1],
  ["preview-shell/settings/access/teams/create.tsx", 1],
  ["preview-shell/settings/states/failed.tsx", 1],
  ["preview-shell/topbar/model/bell.tsx", 2],
  ["preview-shell/topbar/route/status.tsx", 7],
  ["preview-shell/topbar/route/workspaces.tsx", 1],
  ["preview-shell/topbar/topbar.tsx", 2],
  ["preview-shell/workspace-home/list/group-list.tsx", 3],
  // The shared list group heading, moved from the Sessions panel.
  ["rows/list-row.tsx", 3],
  ["sidebar/projects-section.tsx", 2],
]);

const SRC = fileURLToPath(new URL("../../..", import.meta.url));
const OWNER = "preview-shell/settings/catalog/parts.tsx";

const sourcesIn = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return /\.tsx?$/u.test(entry.name) && !/\.(?:test|spec)\./u.test(entry.name)
      ? [path]
      : [];
  });

const picks = (): ReadonlyMap<string, number> =>
  new Map(
    sourcesIn(SRC).flatMap((path) => {
      const name = relative(SRC, path).replaceAll("\\", "/");
      if (name.startsWith(OWNER)) return [];
      const count = readFileSync(path, "utf8").match(PICK)?.length ?? 0;
      return count === 0 ? [] : [[name, count] as const];
    }),
  );

describe("status colours", () => {
  it("come from the status component, or from a source the baseline still holds", () => {
    const found = picks();
    const over = [...found].filter(
      ([name, count]) => count > (BASELINE.get(name) ?? 0),
    );
    expect(over).toEqual([]);
  });

  it("keep the baseline at what the sources still pick, so it only shrinks", () => {
    const found = picks();
    const stale = [...BASELINE].filter(
      ([name, count]) => (found.get(name) ?? 0) < count,
    );
    expect(stale).toEqual([]);
  });
});
