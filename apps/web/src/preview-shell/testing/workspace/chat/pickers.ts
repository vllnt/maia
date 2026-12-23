import { EXECUTOR_IDS } from "@maiaos/protocol/executor";

import type { Picker, PickerOptions, PreviewData } from "../../..";
import { MACHINES } from "../sessions";

import { recordOf } from "./record-of";

/**
 * What the picker offers: the executors by their protocol ids with the effort
 * levels the protocol defines for each. The models are neutral names; the
 * Node reports none yet.
 */
export const PICKER_OPTIONS: PickerOptions = {
  executors: [
    {
      efforts: ["low", "medium", "high", "xhigh", "max"],
      glyph: "alpha",
      id: EXECUTOR_IDS.claudeCode,
      label: "Claude Code",
      models: ["Model L", "Model M", "Model S"],
    },
    {
      efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      glyph: "beta",
      id: EXECUTOR_IDS.codex,
      label: "Codex CLI",
      models: ["Model R", "Model Q"],
    },
    {
      efforts: [],
      glyph: "gamma",
      id: EXECUTOR_IDS.maiaAgent,
      label: "Maia Agent",
      models: [],
    },
  ],
  machines: MACHINES,
};

/** A Session's picker; `changeable` marks what a started Session lets the person switch. */
const picked = (
  executor: string,
  levels: { readonly effort: string; readonly model: string },
  changeable?: Picker["changeable"],
): Picker => ({
  ...(changeable === undefined ? {} : { changeable }),
  ...levels,
  executor,
});

/** The picker each Session and Agent home opens with, by id. */
export const PICKERS: NonNullable<PreviewData["pickers"]> = recordOf([
  ["agent-budget", picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" })],
  [
    "agent-release-home",
    picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
  ],
  [
    "agent-store-text-home",
    picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
  ],
  [
    "agent-triage-home",
    picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
  ],
  ["assistant-home", picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" })],
  [
    "harbor",
    picked(
      EXECUTOR_IDS.claudeCode,
      { effort: "medium", model: "Model L" },
      {
        effort: true,
      },
    ),
  ],
  [
    "harbor-token",
    picked(EXECUTOR_IDS.claudeCode, { effort: "low", model: "Model S" }),
  ],
  [
    "pantry",
    picked(
      EXECUTOR_IDS.claudeCode,
      { effort: "medium", model: "Model L" },
      {
        effort: true,
      },
    ),
  ],
  [
    "pantry-barcode",
    picked(
      EXECUTOR_IDS.codex,
      { effort: "high", model: "Model R" },
      {
        effort: true,
      },
    ),
  ],
  [
    "pantry-build",
    picked(EXECUTOR_IDS.claudeCode, { effort: "xhigh", model: "Model L" }),
  ],
  [
    "pantry-store-text",
    picked(
      EXECUTOR_IDS.claudeCode,
      { effort: "high", model: "Model M" },
      {
        effort: true,
        model: true,
      },
    ),
  ],
  [
    "pantry-sync",
    picked(EXECUTOR_IDS.claudeCode, { effort: "medium", model: "Model L" }),
  ],
  [
    "pantry-units-reply",
    picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
  ],
  [
    "sample-app",
    picked(
      EXECUTOR_IDS.claudeCode,
      { effort: "medium", model: "Model L" },
      {
        effort: true,
      },
    ),
  ],
  [
    "sample-app-time-line",
    picked(EXECUTOR_IDS.maiaAgent, { effort: "", model: "" }),
  ],
]);
