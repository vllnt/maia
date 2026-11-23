import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import {
  emptyForm,
  type FieldErrors,
  localTimezone,
  type RoutineForm,
  validateDraft,
} from "./create-draft.js";

const PROJECT = "project_one";

const CRON_FORM: RoutineForm = {
  eventKind: "",
  executor: EXECUTOR_IDS.codex,
  expression: "0 9 * * 1-5",
  name: "Morning digest",
  paused: false,
  prompt: "Summarize the open issues.",
  scheduleKind: "cron",
  timezone: "Europe/Paris",
};

const EVENT_FORM: RoutineForm = {
  ...CRON_FORM,
  eventKind: "session.stopped",
  expression: "",
  scheduleKind: "event",
  timezone: "",
};

const errorsOf = (form: RoutineForm): FieldErrors => {
  const result = validateDraft(form, PROJECT);
  if (result.ok) throw new Error("The form should not validate.");
  return result.errors;
};

describe("the draft of a cron form", () => {
  it("holds the schedule, the template and the Project, and no paused flag", () => {
    expect(validateDraft(CRON_FORM, PROJECT)).toEqual({
      draft: {
        name: "Morning digest",
        schedule: { expression: "0 9 * * 1-5", timezone: "Europe/Paris" },
        template: {
          executor: EXECUTOR_IDS.codex,
          projectId: PROJECT,
          prompt: "Summarize the open issues.",
        },
      },
      ok: true,
    });
  });

  it("trims the text and puts one space between the cron fields", () => {
    const result = validateDraft(
      {
        ...CRON_FORM,
        expression: "  0   9 * *\t1-5 ",
        name: "  Morning digest ",
        prompt: " Summarize the open issues.\n",
        timezone: " UTC ",
      },
      PROJECT,
    );
    expect(result).toMatchObject({
      draft: {
        name: "Morning digest",
        schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
        template: { prompt: "Summarize the open issues." },
      },
      ok: true,
    });
  });

  it("asks for the paused state when the person did", () => {
    expect(
      validateDraft({ ...CRON_FORM, paused: true }, PROJECT),
    ).toMatchObject({ draft: { paused: true }, ok: true });
  });

  it.each(["0 9 * *", "0 9 * * 1 2", "0 9 * * ?!", ""])(
    "refuses the expression %j as not five fields of cron characters",
    (expression) => {
      expect(Object.keys(errorsOf({ ...CRON_FORM, expression }))).toEqual([
        "expression",
      ]);
    },
  );

  it.each(["", "Europe Paris", "/UTC", "A".repeat(65)])(
    "refuses the time zone %j",
    (timezone) => {
      expect(Object.keys(errorsOf({ ...CRON_FORM, timezone }))).toEqual([
        "timezone",
      ]);
    },
  );

  it("ignores the event kind of a cron form", () => {
    expect(
      validateDraft({ ...CRON_FORM, eventKind: "not.a.kind" }, PROJECT).ok,
    ).toBe(true);
  });
});

describe("the draft of an event form", () => {
  it("holds the event kind as the schedule and no cron fields", () => {
    expect(validateDraft(EVENT_FORM, PROJECT)).toMatchObject({
      draft: { schedule: { event: "session.stopped" } },
      ok: true,
    });
  });

  it("asks for the paused state when the person did", () => {
    expect(
      validateDraft({ ...EVENT_FORM, paused: true }, PROJECT),
    ).toMatchObject({
      draft: { paused: true, schedule: { event: "session.stopped" } },
      ok: true,
    });
  });

  it("refuses an empty event kind and names an example", () => {
    expect(errorsOf({ ...EVENT_FORM, eventKind: "  " })).toEqual({
      eventKind: "Enter an event kind, such as session.stopped.",
    });
  });

  it("refuses a kind the Node does not register", () => {
    expect(errorsOf({ ...EVENT_FORM, eventKind: "session.exploded" })).toEqual({
      eventKind:
        "Unknown event kind. Use a kind the Node records, such as session.stopped.",
    });
  });

  it("ignores the cron fields of an event form", () => {
    expect(
      validateDraft(
        { ...EVENT_FORM, expression: "nonsense", timezone: "??" },
        PROJECT,
      ).ok,
    ).toBe(true);
  });
});

describe("the fields every Routine needs", () => {
  it("names each field left empty", () => {
    expect(
      errorsOf({ ...CRON_FORM, executor: "", name: " ", prompt: "\n" }),
    ).toEqual({
      executor: "Choose an executor.",
      name: "Enter a name.",
      prompt: "Enter a prompt.",
    });
  });

  it("refuses an executor the form does not offer", () => {
    expect(errorsOf({ ...CRON_FORM, executor: "maia-agent" })).toEqual({
      executor: "Choose an executor.",
    });
  });

  it("refuses a name longer than 128 characters and accepts 128 characters of two bytes each", () => {
    expect(
      Object.keys(errorsOf({ ...CRON_FORM, name: "n".repeat(129) })),
    ).toEqual(["name"]);
    expect(
      validateDraft({ ...CRON_FORM, name: "é".repeat(128) }, PROJECT).ok,
    ).toBe(true);
  });

  it("reports the fields of the chosen schedule kind with the shared ones", () => {
    expect(
      Object.keys(
        errorsOf({ ...CRON_FORM, expression: "", name: "", timezone: "" }),
      ).sort(),
    ).toEqual(["expression", "name", "timezone"]);
    expect(
      Object.keys(
        errorsOf({ ...EVENT_FORM, eventKind: "", prompt: "" }),
      ).sort(),
    ).toEqual(["eventKind", "prompt"]);
  });
});

describe("the empty form", () => {
  it("starts as a cron form in the browser's time zone with an executor chosen", () => {
    const form = emptyForm();
    expect(form).toMatchObject({
      executor: EXECUTOR_IDS.claudeCode,
      paused: false,
      scheduleKind: "cron",
      timezone: localTimezone(),
    });
    expect(
      validateDraft(
        { ...form, expression: "0 9 * * *", name: "n", prompt: "p" },
        PROJECT,
      ).ok,
    ).toBe(true);
  });
});
