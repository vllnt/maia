import { EXECUTOR_IDS, findEventKind } from "@maiaos/sdk";

import type { RoutineDraft, RoutineScheduleInput } from "./operations.js";

/**
 * The executors a Routine can start its Sessions with. The form offers these
 * ids as the Node spells them.
 */
export const EXECUTORS: readonly string[] = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
];

/** The longest name the Node accepts, by string length. */
const MAX_NAME_LENGTH = 128;

/** The protocol's five cron fields separated by single spaces; the Node parses what each field means. */
const CRON_PATTERN = /^[0-9A-Za-z*/,-]{1,64}(?: [0-9A-Za-z*/,-]{1,64}){4}$/u;

/** The protocol's shape of an IANA time zone name: `Europe/Paris` or `UTC`. */
const TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/u;
const MAX_TIMEZONE_LENGTH = 64;

/** How a Routine fires: on a cron expression, or on each event of one kind. */
export type ScheduleKind = "cron" | "event";

/** What the form holds, each field as the person typed it. */
export type RoutineForm = {
  readonly eventKind: string;
  readonly executor: string;
  readonly expression: string;
  readonly name: string;
  /** Create the Routine paused: it fires after a resume and not before. */
  readonly paused: boolean;
  readonly prompt: string;
  readonly scheduleKind: ScheduleKind;
  readonly timezone: string;
};

/** A field that can fail a check. */
export type FieldName = Exclude<keyof RoutineForm, "paused" | "scheduleKind">;

/** The words for each field that failed, by field. */
export type FieldErrors = Readonly<Partial<Record<FieldName, string>>>;

/** A draft for the Node to preview, or the reasons the form is not ready. */
export type DraftResult =
  | { readonly draft: RoutineDraft; readonly ok: true }
  | { readonly errors: FieldErrors; readonly ok: false };

/** The browser's time zone, or `UTC` when it names none the protocol accepts. */
export const localTimezone = (): string => {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return TIMEZONE_PATTERN.test(timeZone) ? timeZone : "UTC";
};

/** A form with nothing typed yet: a cron schedule in the browser's time zone. */
export const emptyForm = (): RoutineForm => ({
  eventKind: "",
  executor: EXECUTOR_IDS.claudeCode,
  expression: "",
  name: "",
  paused: false,
  prompt: "",
  scheduleKind: "cron",
  timezone: localTimezone(),
});

type Check = readonly [field: FieldName, error: string | undefined];

const nameError = (name: string): string | undefined => {
  if (name === "") return "Enter a name.";
  return name.length > MAX_NAME_LENGTH
    ? `Use at most ${MAX_NAME_LENGTH} characters.`
    : undefined;
};

const promptError = (prompt: string): string | undefined =>
  prompt === "" ? "Enter a prompt." : undefined;

const executorError = (executor: string): string | undefined =>
  EXECUTORS.includes(executor) ? undefined : "Choose an executor.";

const expressionError = (expression: string): string | undefined =>
  CRON_PATTERN.test(expression)
    ? undefined
    : "Enter five fields separated by spaces, such as 0 9 * * 1-5.";

const timezoneError = (timezone: string): string | undefined =>
  timezone.length <= MAX_TIMEZONE_LENGTH && TIMEZONE_PATTERN.test(timezone)
    ? undefined
    : "Enter a time zone name, such as Europe/Paris or UTC.";

const eventKindError = (kind: string): string | undefined => {
  if (kind === "") return "Enter an event kind, such as session.stopped.";
  return findEventKind(kind) === undefined
    ? "Unknown event kind. Use a kind the Node records, such as session.stopped."
    : undefined;
};

/** One run of spaces between the fields, as the protocol spells an expression. */
const singleSpaced = (expression: string): string =>
  expression.trim().split(/\s+/u).join(" ");

/** The form with its text trimmed, so each check and the draft read one value. */
const tidy = (form: RoutineForm): RoutineForm => ({
  ...form,
  eventKind: form.eventKind.trim(),
  expression: singleSpaced(form.expression),
  name: form.name.trim(),
  prompt: form.prompt.trim(),
  timezone: form.timezone.trim(),
});

const scheduleChecks = (form: RoutineForm): readonly Check[] =>
  form.scheduleKind === "cron"
    ? [
        ["expression", expressionError(form.expression)],
        ["timezone", timezoneError(form.timezone)],
      ]
    : [["eventKind", eventKindError(form.eventKind)]];

const checksOf = (form: RoutineForm): readonly Check[] => [
  ["name", nameError(form.name)],
  ["executor", executorError(form.executor)],
  ["prompt", promptError(form.prompt)],
  ...scheduleChecks(form),
];

const hasError = (check: Check): check is readonly [FieldName, string] =>
  check[1] !== undefined;

const scheduleOf = (form: RoutineForm): RoutineScheduleInput =>
  form.scheduleKind === "cron"
    ? { expression: form.expression, timezone: form.timezone }
    : { event: form.eventKind };

/**
 * Turns the form into the draft the Node previews, or names each field that
 * fails. These hints spare a round trip; the Node checks every field again and
 * stays the authority. The chosen schedule kind decides which fields get
 * checked and sent.
 */
export const validateDraft = (
  input: RoutineForm,
  projectId: string,
): DraftResult => {
  const form = tidy(input);
  const errors: FieldErrors = Object.fromEntries(
    checksOf(form).filter(hasError),
  );
  if (Object.keys(errors).length > 0) return { errors, ok: false };
  return {
    draft: {
      name: form.name,
      ...(form.paused ? { paused: true } : {}),
      schedule: scheduleOf(form),
      template: { executor: form.executor, projectId, prompt: form.prompt },
    },
    ok: true,
  };
};
