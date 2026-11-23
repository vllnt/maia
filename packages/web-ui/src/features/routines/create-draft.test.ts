import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import {
  emptyForm,
  type FieldErrors,
  localTimezone,
  NO_AGENT,
  type RoutineForm,
  validateDraft,
  withListedAgent,
} from "./create-draft.js";

const PROJECT = "project_one";

const AGENT = `agent_${"a".repeat(32)}`;

const CRON_FORM: RoutineForm = {
  agentId: NO_AGENT,
  eventKind: "",
  executor: EXECUTOR_IDS.codex,
  expression: "0 9 * * 1-5",
  mode: "new",
  name: "Morning digest",
  paused: false,
  prompt: "Summarize the open issues.",
  scheduleKind: "cron",
  timezone: "Europe/Paris",
};

const AGENT_FORM: RoutineForm = { ...CRON_FORM, agentId: AGENT };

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

describe("the draft of an Agent's Routine", () => {
  it("names the Agent and a new Session per run, and carries no executor", () => {
    expect(validateDraft(AGENT_FORM, PROJECT)).toEqual({
      draft: {
        name: "Morning digest",
        schedule: { expression: "0 9 * * 1-5", timezone: "Europe/Paris" },
        template: {
          agentId: AGENT,
          mode: "new",
          projectId: PROJECT,
          prompt: "Summarize the open issues.",
        },
      },
      ok: true,
    });
  });

  it("carries the Agent's home Session as the target when the person chose it", () => {
    expect(
      validateDraft({ ...AGENT_FORM, mode: "continue" }, PROJECT),
    ).toMatchObject({
      draft: { template: { agentId: AGENT, mode: "continue" } },
      ok: true,
    });
  });

  it("does not check the executor, which the Agent's Routine does not send", () => {
    expect(validateDraft({ ...AGENT_FORM, executor: "" }, PROJECT).ok).toBe(
      true,
    );
    expect(
      validateDraft({ ...AGENT_FORM, executor: "maia-agent" }, PROJECT),
    ).toMatchObject({ ok: true });
  });

  it("leaves the Agent id to the Node and checks the other fields as before", () => {
    expect(
      validateDraft({ ...AGENT_FORM, agentId: "any text" }, PROJECT).ok,
    ).toBe(true);
    expect(errorsOf({ ...AGENT_FORM, name: " ", prompt: "" })).toEqual({
      name: "Enter a name.",
      prompt: "Enter a prompt.",
    });
  });

  it("sends the executor, and neither an Agent nor a target, when no Agent is chosen", () => {
    const result = validateDraft({ ...CRON_FORM, mode: "continue" }, PROJECT);
    if (!result.ok) throw new Error("The form should validate.");
    expect(result.draft.template).toStrictEqual({
      executor: EXECUTOR_IDS.codex,
      projectId: PROJECT,
      prompt: "Summarize the open issues.",
    });
  });
});

describe("the Agent a Project lists", () => {
  it("stays when the Project lists it", () => {
    expect(withListedAgent(AGENT_FORM, [AGENT, "agent_other"])).toBe(
      AGENT_FORM,
    );
  });

  it.each<[string, readonly string[]]>([
    ["the Project lists other Agents", ["agent_other"]],
    ["the Node has listed none yet", []],
  ])("goes when %s", (_case, listed) => {
    expect(withListedAgent(AGENT_FORM, listed)).toEqual({
      ...AGENT_FORM,
      agentId: NO_AGENT,
    });
  });

  it("keeps the rest of the form, the target included", () => {
    expect(
      withListedAgent({ ...AGENT_FORM, mode: "continue" }, []),
    ).toMatchObject({ mode: "continue", name: "Morning digest" });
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
  it("starts as a cron form in the browser's time zone with an executor, no Agent and a new Session per run", () => {
    const form = emptyForm();
    expect(form).toMatchObject({
      agentId: NO_AGENT,
      executor: EXECUTOR_IDS.claudeCode,
      mode: "new",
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
