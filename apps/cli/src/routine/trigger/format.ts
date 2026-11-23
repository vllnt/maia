import {
  type RoutineTrigger,
  type RoutineTriggerCreateConfirmResult,
  type RoutineTriggerCreatePreviewResult,
  type RoutineTriggerDisableResult,
  type RoutineTriggerFilter,
  type RoutineTriggerListResult,
  routineTriggerPath,
} from "@maiaos/sdk";

import { formatRows } from "../../command-line/emit/index.js";

export type RoutineTriggerResult =
  | RoutineTriggerCreateConfirmResult
  | RoutineTriggerCreatePreviewResult
  | RoutineTriggerDisableResult
  | RoutineTriggerListResult;

/** JSON output is the lossless SDK result; text keeps one line per trigger. */
export type CliRoutineTriggerResult = {
  readonly command: RoutineTriggerResult["method"];
  readonly result: RoutineTriggerResult;
};

/** A string filter value reads in quotes, so `"42"` and `42` differ. */
const filterText = ({ equals, path }: RoutineTriggerFilter): string =>
  `${path}=${JSON.stringify(equals)}`;

const filtersText = (filters: readonly RoutineTriggerFilter[]): string =>
  filters.length === 0 ? "-" : filters.map(filterText).join(",");

const SECRET_NOTE =
  "note\tThe signing secret is in the Node secret store; no command shows it.\n";

/** The settings a trigger carries, one per line, for a preview or a new trigger. */
const settings = (
  routineId: string,
  ratePerMinute: number,
  filters: readonly RoutineTriggerFilter[],
): string =>
  [
    `routine\t${routineId}`,
    `rate\t${String(ratePerMinute)} per minute`,
    ...filters.map((filter) => `filter\t${filterText(filter)}`),
  ]
    .map((line) => `${line}\n`)
    .join("");

const formatPreview = (result: RoutineTriggerCreatePreviewResult): string =>
  `${result.triggerId}\t${routineTriggerPath(result.triggerId)}\t${result.expiresAt}\n${settings(result.routineId, result.ratePerMinute, result.filters)}`;

/** A trigger a command created or disabled, with the receipt that proves it. */
type Changed = Pick<
  RoutineTriggerDisableResult,
  "delivery" | "receipt" | "trigger"
>;

const changed = ({ delivery, receipt, trigger }: Changed): string =>
  `${trigger.id}\t${routineTriggerPath(trigger.id)}\t${trigger.state}\t${trigger.revision}\t${receipt.receiptId}\t${delivery}\n`;

const formatCreated = (result: RoutineTriggerCreateConfirmResult): string => {
  const { filters, ratePerMinute, routineId } = result.trigger;
  return `${changed(result)}${settings(routineId, ratePerMinute, filters)}${SECRET_NOTE}`;
};

const triggerRow = (trigger: RoutineTrigger): string =>
  [
    trigger.id,
    routineTriggerPath(trigger.id),
    trigger.state,
    trigger.revision,
    `${String(trigger.ratePerMinute)}/min`,
    filtersText(trigger.filters),
  ].join("\t");

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatRoutineTriggerResult = ({
  result,
}: CliRoutineTriggerResult): string => {
  switch (result.method) {
    case "routine.trigger.list":
      return formatRows(result.triggers, triggerRow, {
        empty: "No triggers.",
        headers: ["TRIGGER", "PATH", "STATE", "REVISION", "RATE", "FILTERS"],
      });
    case "routine.trigger.create.preview":
      return formatPreview(result);
    case "routine.trigger.create.confirm":
      return formatCreated(result);
    case "routine.trigger.disable":
      return changed(result);
  }
};
