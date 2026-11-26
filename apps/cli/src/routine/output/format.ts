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
  RoutineRunsResult,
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
  | RoutineRunsResult
  | RoutineShowResult;

/** JSON output is the lossless SDK result; text keeps one line per routine or fire. */
export type CliRoutineResult = {
  readonly command: RoutineResult["method"];
  readonly result: RoutineResult;
};

export const isRoutineResult = (result: {
  readonly command: string;
}): result is CliRoutineResult => result.command.startsWith("routine.");

const scheduleText = ({ schedule }: Routine): string => {
  if ("event" in schedule) return `on event ${schedule.event}`;
  if ("at" in schedule) return `once at ${schedule.at}`;
  if ("everyMinutes" in schedule)
    return `every ${String(schedule.everyMinutes)} min from ${schedule.startsAt}`;
  return `${schedule.expression} ${schedule.timezone}`;
};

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

/** An event fire names the journal event it consumed beside its trigger. */
const triggerText = ({ eventId, triggerKind }: RoutineFire): string =>
  eventId === undefined ? triggerKind : `${triggerKind}:${eventId}`;

const fireCells = (fire: RoutineFire): readonly string[] => [
  fire.scheduledAt,
  triggerText(fire),
  fire.outcome,
  fire.reason ?? "-",
  fire.sessionId ?? "-",
  fire.turnState ?? "-",
  String(fire.missed ?? 0),
  causeText(fire),
];

const FIRE_HEADERS = [
  "SCHEDULED",
  "TRIGGER",
  "OUTCOME",
  "REASON",
  "SESSION",
  "TURN",
  "MISSED",
  "CAUSE",
];

const fireRow = (fire: RoutineFire): string => fireCells(fire).join("\t");

/** A fire of any routine on the Node: its routine leads the cells `routine show` gives. */
const runRow = (fire: RoutineFire): string =>
  [fire.routineId, ...fireCells(fire)].join("\t");

/** The precheck's words, its timeout and the confirmed digest of its script files. */
const precheckLines = ({ precheck }: Routine): readonly string[] =>
  precheck === undefined
    ? []
    : [
        `precheck\t${cell(precheck.command.join(" "))}\ttimeout=${String(precheck.timeoutSeconds)}s\t${precheck.digest}`,
      ];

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
    ...precheckLines(routine),
    `prompt\t${cell(routine.template.prompt)}`,
    formatRows(fires, fireRow, {
      empty: "No fires yet.",
      headers: FIRE_HEADERS,
    }),
  ].join("\n");

const formatPreview = (result: RoutineCreatePreviewResult): string =>
  `${result.routineId}\t${result.expiresAt}\n${result.nextFires
    .map((fire) => `next\t${fire}\n`)
    .join("")}${
    result.precheckDigest === undefined
      ? ""
      : `precheck\t${result.precheckDigest}\n`
  }`;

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

const formatRuns = ({ items, nextCursor }: RoutineRunsResult): string =>
  withNextPage(
    formatRows(items, runRow, {
      empty: "No fires yet.",
      headers: ["ROUTINE", ...FIRE_HEADERS],
    }),
    nextCursor,
  );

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
    case "routine.runs":
      return formatRuns(result);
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
