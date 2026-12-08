import type {
  Trigger,
  TriggerCancelResult,
  TriggerCreateResult,
  TriggerFire,
  TriggerListResult,
  TriggerShowResult,
} from "@maiaos/sdk";

import {
  cell,
  fields,
  formatRows,
  tab,
} from "../../command-line/emit/index.js";

export type TriggerResult =
  | TriggerCancelResult
  | TriggerCreateResult
  | TriggerListResult
  | TriggerShowResult;

/** JSON output is the lossless SDK result; text is one line per trigger a change touched, a table for a list and the record for a show. */
export type CliTriggerResult = {
  readonly command: TriggerResult["method"];
  readonly result: TriggerResult;
};

/** What a trigger waits on: the Session or the pull request link it watches, or its due time. */
const watches = ({ schedule, target }: Trigger): string => {
  if (target !== undefined)
    return "sessionId" in target ? target.sessionId : target.linkId;
  if (schedule === undefined) return "-";
  return "at" in schedule
    ? `at ${schedule.at}`
    : `every ${String(schedule.everyMinutes)}m`;
};

const fires = ({ firesUsed, maxFires }: Trigger) =>
  `${String(firesUsed)}/${String(maxFires)}`;

/** One line for a trigger a change touched: its ID, state, receipt and whether the command was new. */
const changed =
  (result: TriggerCancelResult | TriggerCreateResult) => (trigger: Trigger) =>
    `${tab([trigger.triggerId, trigger.state, result.receipt.receiptId, result.delivery])}\n`;

const formatList = ({ items }: TriggerListResult): string =>
  formatRows(
    items,
    (trigger) =>
      tab([
        trigger.triggerId,
        trigger.sessionId,
        trigger.source,
        trigger.state,
        fires(trigger),
        watches(trigger),
        trigger.topics.join(","),
      ]),
    {
      empty: "No triggers.",
      headers: [
        "TRIGGER",
        "SESSION",
        "SOURCE",
        "STATE",
        "FIRES",
        "WATCHES",
        "TOPICS",
      ],
    },
  );

const formatFire = (fire: TriggerFire) =>
  `${tab([fire.occurredAt, fire.topic, fire.outcome, fire.refusalCode ?? "-", cell(fire.eventKey)])}\n`;

/** A trigger as a person reads it, then its newest fires. */
const formatShow = ({ fires: recent, trigger }: TriggerShowResult): string =>
  `${fields([
    ["Trigger", trigger.triggerId],
    ["Session", trigger.sessionId],
    ["Source", trigger.source],
    ["Watches", watches(trigger)],
    ["Topics", trigger.topics.join(",")],
    ["State", trigger.state],
    ["Reason", trigger.stateReason],
    ["Delivery", trigger.delivery],
    ["Fires", fires(trigger)],
    ["Next due", trigger.nextDueAt],
    ["Expires", trigger.expiresAt],
    ["Note", trigger.note],
    ["Created", `${trigger.createdAt} by ${trigger.createdBy}`],
  ])}${recent.length === 0 ? "" : `\nFires:\n${recent.map(formatFire).join("")}`}`;

export const formatTriggerResult = ({ result }: CliTriggerResult): string => {
  switch (result.method) {
    case "trigger.cancel":
      return result.triggers.map(changed(result)).join("");
    case "trigger.create":
      return changed(result)(result.trigger);
    case "trigger.list":
      return formatList(result);
    case "trigger.show":
      return formatShow(result);
  }
};
