import type { StatusTone } from "@maiaos/client-core/status-tone";

import type { Member } from "../access";

import type { AuditEvent, AuditReceipt, AuditResult } from "./model";

import { countText, formatInstant, relativeText } from "..";

const HOUR = 3_600_000;

export type RangeId = "1d" | "7d" | "30d";

export const RANGES: readonly {
  readonly id: RangeId;
  readonly label: string;
  readonly span: number;
}[] = [
  { id: "1d", label: "24 hours", span: 24 * HOUR },
  { id: "7d", label: "7 days", span: 7 * 24 * HOUR },
  { id: "30d", label: "30 days", span: 30 * 24 * HOUR },
];

/** The range a form value names; an unknown value is 7 days. */
export const rangeOf = (value: string): RangeId =>
  RANGES.find(({ id }) => id === value)?.id ?? "7d";

export type Filters = {
  readonly action: string;
  readonly actor: string;
  readonly project: string;
  readonly range: RangeId;
};

export const NO_FILTERS: Filters = {
  action: "",
  actor: "",
  project: "",
  range: "7d",
};

const spanOf = (range: RangeId): number =>
  RANGES.find(({ id }) => id === range)?.span ?? 0;

/** The events inside the range that match every filter set, newest first. */
export const filterEvents = (
  events: readonly AuditEvent[],
  filters: Filters,
  now: number,
): readonly AuditEvent[] =>
  events
    .filter(
      (event) =>
        Date.parse(event.at) >= now - spanOf(filters.range) &&
        (filters.actor === "" || event.actorId === filters.actor) &&
        (filters.action === "" || event.action === filters.action) &&
        (filters.project === "" || event.projectId === filters.project),
    )
    .toSorted((left, right) => Date.parse(right.at) - Date.parse(left.at));

export const PAGE_SIZE = 8;

/** The newest events that fit the pages shown so far, and the count still to load. */
export const pageOf = (
  events: readonly AuditEvent[],
  pages: number,
): { readonly remaining: number; readonly rows: readonly AuditEvent[] } => {
  const rows = events.slice(0, pages * PAGE_SIZE);
  return { remaining: events.length - rows.length, rows };
};

export type Option = { readonly label: string; readonly value: string };

const unique = (values: readonly string[]): readonly string[] => [
  ...new Set(values),
];

/** A member's name from their id; the id itself for one the roster does not hold. */
export const nameOfId = (members: readonly Member[], id: string): string =>
  members.find(({ principal }) => principal.id === id)?.principal.name ?? id;

export const actorOptions = (
  events: readonly AuditEvent[],
  members: readonly Member[],
): readonly Option[] =>
  unique(events.map(({ actorId }) => actorId))
    .map((value) => ({ label: nameOfId(members, value), value }))
    .toSorted((left, right) => left.label.localeCompare(right.label, "en"));

export const actionOptions = (
  events: readonly AuditEvent[],
): readonly Option[] =>
  unique(events.map(({ action }) => action))
    .toSorted((left, right) => left.localeCompare(right, "en"))
    .map((value) => ({ label: value, value }));

export const projectOptions = (
  events: readonly AuditEvent[],
  projects: readonly { readonly id: string; readonly name: string }[],
): readonly Option[] =>
  projects
    .filter(({ id }) => events.some(({ projectId }) => projectId === id))
    .map(({ id, name }) => ({ label: name, value: id }));

/** What the empty list offers: a wider range first, then clearing the filters, else nothing. */
export const emptyActionOf = (
  filters: Filters,
): "clear" | "widen" | undefined => {
  if (filters.range !== "30d") return "widen";
  const set =
    filters.action !== "" || filters.actor !== "" || filters.project !== "";
  return set ? "clear" : undefined;
};

const widerRange = (range: RangeId): RangeId => {
  const index = RANGES.findIndex(({ id }) => id === range);
  return RANGES[Math.min(index + 1, RANGES.length - 1)]?.id ?? range;
};

/** The filters after the empty state's action. */
export const relaxed = (filters: Filters): Filters =>
  filters.range === "30d"
    ? { ...NO_FILTERS, range: "30d" }
    : { ...filters, range: widerRange(filters.range) };

export const resultView = (
  result: AuditResult,
): { readonly label: string; readonly tone: StatusTone } => {
  if (result === "done") return { label: "Done", tone: "ok" };
  if (result === "failed") return { label: "Failed", tone: "broken" };
  return { label: "Refused", tone: "needs-you" };
};

/** `3m ago`; text for an instant the page cannot read. */
export const timeText = (at: string, now: number): string =>
  relativeText(at, now) ?? "Unknown time";

/** The rows of a receipt, as label and value. */
export const receiptRows = (
  event: AuditEvent,
  members: readonly Member[],
): readonly (readonly [label: string, value: string])[] => {
  const { at, receipt } = event;
  return [
    ["Time", formatInstant(at)],
    ["Operation", receipt.operation],
    ["Input digest", receipt.digest],
    ["Revision", String(receipt.revision)],
    [
      "Confirmed by",
      receipt.confirmerId === undefined
        ? "No confirmation needed"
        : nameOfId(members, receipt.confirmerId),
    ],
    ["Idempotency key", receipt.idempotencyKey],
    ["Outcome", receipt.outcome],
  ];
};

const EXPORT_HEADER: readonly string[] = [
  "Time",
  "Actor",
  "On behalf of",
  "Action",
  "Code",
  "Target",
  "Project",
  "Result",
  "Operation",
  "Input digest",
  "Revision",
  "Confirmed by",
  "Idempotency key",
];

type Projects = readonly { readonly id: string; readonly name: string }[];

const nameOrBlank = (
  members: readonly Member[],
  id: string | undefined,
): string => (id === undefined ? "" : nameOfId(members, id));

const receiptCells = (
  receipt: AuditReceipt,
  members: readonly Member[],
): readonly string[] => [
  receipt.operation,
  receipt.digest,
  String(receipt.revision),
  nameOrBlank(members, receipt.confirmerId),
  receipt.idempotencyKey,
];

const exportRow = (
  event: AuditEvent,
  members: readonly Member[],
  projects: Projects,
): readonly string[] => {
  const {
    action,
    actorId,
    at,
    onBehalfOfId,
    projectId,
    receipt,
    result,
    sentence,
    target,
  } = event;
  return [
    at,
    nameOfId(members, actorId),
    nameOrBlank(members, onBehalfOfId),
    sentence,
    action,
    target,
    projects.find(({ id }) => id === projectId)?.name ?? "",
    result,
    ...receiptCells(receipt, members),
  ];
};

/** The events as CSV rows with a header: what the Export button saves. */
export const eventRows = (
  events: readonly AuditEvent[],
  members: readonly Member[],
  projects: Projects,
): readonly (readonly string[])[] => [
  EXPORT_HEADER,
  ...events.map((event) => exportRow(event, members, projects)),
];

/** The event an export leaves in the log: an export is an audited action too. */
export const exportEvent = ({
  actorId,
  count,
  now,
  sequence,
}: {
  readonly actorId: string;
  readonly count: number;
  readonly now: number;
  readonly sequence: number;
}): AuditEvent => ({
  action: "audit.export",
  actorId,
  at: new Date(now).toISOString(),
  id: `ev-export-${String(sequence)}`,
  receipt: {
    digest: `sha256:${String(sequence).padStart(16, "0")}`,
    idempotencyKey: `idem-export-${String(sequence)}`,
    operation: "audit.export",
    outcome: "Applied.",
    revision: sequence,
  },
  result: "done",
  sentence: "Exported the audit log",
  target: countText(count, "event", "events"),
});

/** The log and the notice after someone exports the events that match: the export joins the log. */
export const afterExport = ({
  actorId,
  events,
  matching,
  now,
}: {
  readonly actorId: string;
  readonly events: readonly AuditEvent[];
  readonly matching: number;
  readonly now: number;
}): { readonly events: readonly AuditEvent[]; readonly notice: string } => ({
  events: [
    ...events,
    exportEvent({
      actorId,
      count: matching,
      now,
      sequence: events.length + 1,
    }),
  ],
  notice: `Exported ${countText(matching, "event", "events")}. The export is in the log too.`,
});
