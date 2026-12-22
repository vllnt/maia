import { GoalChip } from "../../goal";
import { GoalDetailPanel } from "../../preview-shell/goals";
import { Launcher } from "../../preview-shell/launcher";
import { SessionPane } from "../../preview-shell/session-tab";
import type { ShellSlotRegistry } from "../../slots";

import { PreviewScreen, SettingsPage } from "./screen";

/**
 * The features that fill the shell's slots today, each in the slot it
 * occupies. A slot the protocol lists and no feature fills stays empty;
 * `src/slots` holds where each slot sits and checks this table against the
 * protocol's list.
 */
export const SHELL_SLOT_REGISTRY = {
  ["composer.chip"]: [{ feature: "goal", render: GoalChip }],
  ["navigation.page"]: [{ feature: "screen", render: PreviewScreen }],
  ["palette.command"]: [{ feature: "launcher", render: Launcher }],
  ["panel.session"]: [{ feature: "session", render: SessionPane }],
  ["panel.task"]: [{ feature: "task", render: GoalDetailPanel }],
  ["settings.page"]: [{ feature: "settings-section", render: SettingsPage }],
} satisfies ShellSlotRegistry;
