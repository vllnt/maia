import type {
  Routine,
  RoutineCreateConfirmResult,
  RoutineCreatePreviewResult,
  RoutineDisableConfirmResult,
  RoutineDisablePreviewResult,
  RoutineFire,
  RoutineListResult,
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunConfirmResult,
  RoutineRunPreviewResult,
  RoutineShowResult,
} from "@maiaos/sdk";

import { formatMerged } from "../../address-space/index.js";
import { cell, formatRows, withNextPage } from "../../command-line/index.js";
import type { ListedNode } from "../../fleet/index.js";

export type RoutineResult =
  | RoutineCreateConfirmResult
  | RoutineCreatePreviewResult
  | RoutineDisableConfirmResult
  | RoutineDisablePreviewResult
  | RoutineListResult
  | RoutinePauseResult
  | RoutineResumeResult
  | RoutineRunConfirmResult
  | RoutineRunPreviewResult
  | RoutineShowResult;

/** JSON output is the lossless SDK result; text keeps one line per routine or fire. */
export type CliRoutineResult = {
  readonly command: RoutineResult["method"];
  readonly result: RoutineResult;
};

export const isRoutineResult = (result: {
  readonly command: string;
}): result is CliRoutineResult => result.command.startsWith("routine.");

const scheduleText = (routine: Routine): string =>
  `${routine.schedule.expression} ${routine.schedule.timezone}`;

const routineRow = (routine: Routine): string =>
  [
    routine.id,
    routine.state,
    routine.nextFireAt ?? "-",
    scheduleText(routine),
    cell(routine.name),
  ].join("\t");

/**
 * The turn's failure reason, with the runtime's code and message when it gave
 * them; a fire with no turn shows why its Session failed to start.
 */
const causeText = ({ failure, failureReason }: RoutineFire): string => {
  if (failure === undefined) return failureReason ?? "-";
  return failureReason === undefined
    ? `${failure.code}: ${cell(failure.message)}`
    : `${failureReason} (${failure.code}): ${cell(failure.message)}`;
};

const fireRow = (fire: RoutineFire): string =>
  [
    fire.scheduledAt,
    fire.triggerKind,
    fire.outcome,
    fire.reason ?? "-",
    fire.sessionId ?? "-",
    fire.turnState ?? "-",
    String(fire.missed ?? 0),
    causeText(fire),
  ].join("\t");

const formatShow = ({ fires, routine }: RoutineShowResult): string =>
  [
    `${routine.id}\t${routine.state}\trevision=${routine.revision}\t${cell(routine.name)}`,
    `schedule\t${scheduleText(routine)}`,
    `next\t${routine.nextFireAt ?? "-"}`,
    `project\t${routine.template.projectId}`,
    ...(routine.template.agentId === undefined
      ? []
      : [`agent\t${routine.template.agentId}`]),
    ...(routine.template.mode === "continue" ? ["mode\tcontinue"] : []),
    `prompt\t${cell(routine.template.prompt)}`,
    formatRows(fires, fireRow, {
      empty: "No fires yet.",
      headers: [
        "SCHEDULED",
        "TRIGGER",
        "OUTCOME",
        "REASON",
        "SESSION",
        "TURN",
        "MISSED",
        "CAUSE",
      ],
    }),
  ].join("\n");

const formatPreview = (result: RoutineCreatePreviewResult): string =>
  `${result.routineId}\t${result.expiresAt}\n${result.nextFires
    .map((fire) => `next\t${fire}\n`)
    .join("")}`;

const formatChangePreview = (
  result: RoutineDisablePreviewResult | RoutineRunPreviewResult,
): string => `${result.routineId}\t${result.expiresAt}\t${cell(result.name)}\n`;

type Changed =
  | RoutineCreateConfirmResult
  | RoutineDisableConfirmResult
  | RoutinePauseResult
  | RoutineResumeResult;

/** The last column is the next fire: `-` while the routine does not fire. */
const formatChanged = ({ delivery, receipt, routine }: Changed): string =>
  `${routine.id}\t${routine.state}\t${routine.revision}\t${receipt.receiptId}\t${delivery}\t${routine.nextFireAt ?? "-"}\n`;

const ROUTINE_HEADERS = ["ROUTINE", "STATE", "NEXT FIRE", "SCHEDULE", "NAME"];

/** Every Node's routines, each labeled with its Node, and each Node's next page or failure. */
export type CliRoutineList = {
  readonly command: "routine.list";
  readonly result: {
    readonly items: readonly (Routine & { readonly node: string })[];
    readonly method: "routine.list";
    readonly nodes: readonly ListedNode[];
  };
};

/** A merged list leads with a NODE column and ends with each Node's next page or failure. */
export const formatRoutineList = ({ result }: CliRoutineList): string =>
  formatMerged(result, routineRow, {
    empty: "No routines.",
    headers: ROUTINE_HEADERS,
  });

/** The fire waits for the Node's next tick; `routine show` follows it. */
const formatRun = ({
  delivery,
  fire,
  receipt,
}: RoutineRunConfirmResult): string =>
  `${fire.id}\t${fire.outcome}\t${fire.routineId}\t${receipt.receiptId}\t${delivery}\n`;

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatRoutineResult = ({ result }: CliRoutineResult): string => {
  switch (result.method) {
    case "routine.list":
      return withNextPage(
        formatRows(result.items, routineRow, {
          empty: "No routines.",
          headers: ROUTINE_HEADERS,
        }),
        result.nextCursor,
      );
    case "routine.show":
      return formatShow(result);
    case "routine.create.preview":
      return formatPreview(result);
    case "routine.disable.preview":
    case "routine.run.preview":
      return formatChangePreview(result);
    case "routine.create.confirm":
    case "routine.pause":
    case "routine.resume":
    case "routine.disable.confirm":
      return formatChanged(result);
    case "routine.run.confirm":
      return formatRun(result);
  }
};
