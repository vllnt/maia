import { EXECUTOR_IDS, MIN_ROUTINE_INTERVAL_MINUTES } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandCall } from "../../command/index.js";
import { HostProvider } from "../../host/index.js";
import { scriptedReads } from "../../testing/scripted-reads.js";
import { answerWith } from "../../testing/scripted-transport.js";

import {
  CreateRoutineScreen,
  CreateRoutineView,
  type CreateRoutineViewProps,
  routineCreateRun,
} from "./create.js";
import { emptyForm, type RoutineForm, validateDraft } from "./create-draft.js";
import type { Created, CreatePreview, RoutineDraft } from "./operations.js";

const PROJECT = "project_one";

const CRON_FORM: RoutineForm = {
  ...emptyForm(),
  expression: "0 9 * * 1-5",
  name: "Morning digest",
  prompt: "Summarize the open issues.",
  timezone: "UTC",
};

const EVENT_FORM: RoutineForm = {
  ...CRON_FORM,
  eventKind: "session.stopped",
  scheduleKind: "event",
};

const CRON_PREVIEW: CreatePreview = {
  expiresAt: "2026-11-23T10:15:00.000Z",
  inputDigest: `sha256:${"a".repeat(64)}`,
  method: "routine.create.preview",
  name: "Morning digest",
  nextFires: ["2026-11-24T09:00:00.000Z", "2026-11-25T09:00:00.000Z"],
  proof: "p".repeat(43),
  routineId: `routine_${"1".repeat(32)}`,
  schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
};

const EVENT_PREVIEW: CreatePreview = {
  ...CRON_PREVIEW,
  nextFires: [],
  schedule: { event: "session.stopped" },
};

const CREATED: Created = {
  delivery: "new",
  method: "routine.create.confirm",
  routine: {
    id: CRON_PREVIEW.routineId,
    name: "Morning digest",
    state: "paused",
  },
};

const CALL: CommandCall = {
  commandId: "command_test",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

const view = (overrides: Partial<CreateRoutineViewProps> = {}): string =>
  renderToStaticMarkup(
    <CreateRoutineView
      errors={{}}
      form={CRON_FORM}
      onAnother={vi.fn()}
      onBack={vi.fn()}
      onChange={vi.fn()}
      onConfirm={vi.fn()}
      onPreview={vi.fn()}
      onRetry={vi.fn()}
      state={{ status: "idle" }}
      {...overrides}
    />,
  );

/** The attributes of the button with this name, or undefined when there is none. */
const buttonOf = (html: string, name: string): string | undefined =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(html)?.[1];

const status = (html: string): string =>
  /<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "";

const draftOf = (form: RoutineForm): RoutineDraft => {
  const result = validateDraft(form, PROJECT);
  if (!result.ok) throw new Error("The form should validate.");
  return result.draft;
};

describe("the New routine screen", () => {
  it("has one h1 and reads the Projects before it shows the form", () => {
    const { host } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <CreateRoutineScreen />
      </HostProvider>,
    );
    expect(html.match(/<h1>/gu)).toHaveLength(1);
    expect(html).toContain("<h1>New routine</h1>");
    expect(html).toContain("Loading Projects…");
  });
});

describe("the form", () => {
  it("labels every field of a cron Routine and offers the executors a Routine can use", () => {
    const html = view();
    ["Name", "Executor", "Prompt", "Cron expression", "Time zone"].forEach(
      (label) => {
        expect(html).toContain(`>${label}</label>`);
      },
    );
    expect(html).toContain("<legend>Schedule</legend>");
    expect(html).toContain("<span>Cron</span>");
    expect(html).toContain("<span>Event</span>");
    expect(html).toContain("<span>Create paused</span>");
    expect(html).toContain(`value="${EXECUTOR_IDS.claudeCode}"`);
    expect(html).toContain(`value="${EXECUTOR_IDS.codex}"`);
    expect(html).not.toContain("Event kind");
    expect(html).toContain('value="UTC"');
    expect(buttonOf(html, "Preview")).not.toContain("disabled");
  });

  it("asks for an event kind, with an example, instead of the cron fields", () => {
    const html = view({ form: EVENT_FORM });
    expect(html).toContain(">Event kind</label>");
    expect(html).toContain("such as session.stopped");
    expect(html).not.toContain("Cron expression");
    expect(html).not.toContain(">Time zone</label>");
  });

  it("marks each field that failed and ties its words to it", () => {
    const html = view({
      errors: { expression: "Enter five fields.", name: "Enter a name." },
    });
    expect(html).toContain('id="routine-name-error">Enter a name.</p>');
    expect(html).toMatch(
      /<input[^>]*aria-describedby="routine-name-error"[^>]*aria-invalid="true"/u,
    );
    expect(html).toMatch(
      /<input[^>]*aria-describedby="routine-expression-hint routine-expression-error"/u,
    );
    expect(html).toMatch(/<select[^>]*aria-invalid="false"/u);
    expect(status(html)).toBe("Fix the marked fields, then preview again.");
  });

  it("disables the fields and the button while the Node makes the preview", () => {
    const html = view({ state: { status: "previewing" } });
    expect(html).toMatch(/<fieldset[^>]*disabled=""/u);
    expect(buttonOf(html, "Preview")).toContain("disabled");
    expect(status(html)).toBe("Asking the Node for a preview…");
  });
});

describe("the preview", () => {
  it("shows what the Node returned: the id, the schedule, each next fire and the expiry", () => {
    const html = view({
      state: { preview: CRON_PREVIEW, status: "previewed" },
    });
    expect(html).toContain(
      '<h2 id="routine-preview-title" tabindex="-1">Preview</h2>',
    );
    expect(html).toContain(CRON_PREVIEW.routineId);
    expect(html).toContain("0 9 * * 1-5 (UTC)");
    expect(html).toContain('aria-label="Next fires"');
    expect(html).toContain(
      '<time dateTime="2026-11-24T09:00:00.000Z">2026-11-24 09:00 UTC</time>',
    );
    expect(html).toContain(
      '<time dateTime="2026-11-25T09:00:00.000Z">2026-11-25 09:00 UTC</time>',
    );
    expect(html).toContain(
      '<time dateTime="2026-11-23T10:15:00.000Z">2026-11-23 10:15 UTC</time>',
    );
    expect(buttonOf(html, "Create routine")).not.toContain("disabled");
    expect(buttonOf(html, "Back to edit")).not.toContain("disabled");
    expect(html).not.toContain(">Name</label>");
    expect(status(html)).toBe(
      "Preview ready. Review it, then create the Routine.",
    );
  });

  it("says an event Routine fires on each event of its kind and lists no next fires", () => {
    const html = view({
      state: { preview: EVENT_PREVIEW, status: "previewed" },
    });
    expect(html).toContain("Fires on each session.stopped event");
    expect(html).not.toContain("Next fires");
    expect(html).not.toContain("<ol");
  });

  it("disables both buttons while the confirmation is in flight", () => {
    const html = view({
      state: { preview: CRON_PREVIEW, status: "confirming" },
    });
    expect(buttonOf(html, "Create routine")).toContain("disabled");
    expect(buttonOf(html, "Back to edit")).toContain("disabled");
    expect(status(html)).toBe("Creating the Routine…");
  });
});

describe("where focus goes when the stage changes", () => {
  it("lets the heading of the preview take focus, and no other heading", () => {
    const html = view({
      state: { preview: CRON_PREVIEW, status: "previewed" },
    });
    expect(html.match(/tabindex="-1"/gu)).toHaveLength(1);
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Preview<\/h2>/u);
    expect(view()).not.toContain("tabindex");
  });
});

describe("the created Routine", () => {
  it("says what the Node created, in a polite live region, and offers another", () => {
    const html = view({ state: { receipt: CREATED, status: "done" } });
    expect(status(html)).toBe("Created Morning digest (paused)");
    expect(html).toContain('aria-live="polite"');
    expect(buttonOf(html, "Create another")).toBeDefined();
    expect(html).not.toContain("Preview");
  });
});

type State = CreateRoutineViewProps["state"];

const onPreview = (
  failure:
    | { readonly code: string; readonly reason: "invalid" | "unknown" }
    | { readonly reason: "conflict" | "denied" | "offline" | "unavailable" }
    | { readonly reason: "unknown" },
): State => ({ ...failure, stage: "preview", status: "failed" });

describe("a failure of the preview", () => {
  it.each<[State, string]>([
    [onPreview({ reason: "denied" }), "This session may not create Routines."],
    [
      onPreview({ reason: "unavailable" }),
      "This Node does not offer Routine creation yet.",
    ],
    [onPreview({ reason: "offline" }), "The Node did not answer. Try again."],
    [
      onPreview({ reason: "conflict" }),
      "The Project changed or is gone. Pick it again, then preview.",
    ],
    [
      onPreview({ code: "routine_schedule_invalid", reason: "invalid" }),
      "The Node does not accept this schedule. Check the expression, time zone or event kind.",
    ],
    [
      onPreview({ code: "routine_interval_too_short", reason: "invalid" }),
      `The schedule fires more often than every ${MIN_ROUTINE_INTERVAL_MINUTES} minutes. Choose a longer interval.`,
    ],
    [
      onPreview({ code: "path_invalid", reason: "invalid" }),
      "The Node refused this Routine. Check its fields.",
    ],
    [
      onPreview({ code: "routine_event_unknown", reason: "unknown" }),
      "The Node does not know this event kind. Use a kind it records, such as session.stopped.",
    ],
    [
      onPreview({ code: "routine_limit_reached", reason: "unknown" }),
      "This Project holds as many live Routines as it may. Disable one, then try again.",
    ],
    [
      onPreview({ code: "storage_failed", reason: "unknown" }),
      "The Node could not create the Routine.",
    ],
    [
      onPreview({ reason: "unknown" }),
      "The Node could not create the Routine.",
    ],
  ])(
    "words the state on the form, which stays open to edit",
    (state, words) => {
      const html = view({ state });
      expect(status(html)).toBe(words);
      expect(html).toContain(">Name</label>");
      expect(buttonOf(html, "Preview")).not.toContain("disabled");
    },
  );
});

describe("a failure of the confirmation", () => {
  it("keeps the preview after an unanswered confirmation and offers the same confirmation again", () => {
    const html = view({
      state: {
        preview: CRON_PREVIEW,
        reason: "offline",
        stage: "confirm",
        status: "failed",
      },
    });
    expect(status(html)).toBe(
      "The Node did not answer, so the Routine may already exist. Try again to find out.",
    );
    expect(html).toContain(CRON_PREVIEW.routineId);
    expect(buttonOf(html, "Try again")).not.toContain("disabled");
    expect(buttonOf(html, "Back to edit")).toBeDefined();
    expect(buttonOf(html, "Create routine")).toBeUndefined();
  });

  it("drops the preview of a refused confirmation and asks for a new preview on the form", () => {
    const html = view({
      state: { reason: "conflict", stage: "confirm", status: "failed" },
    });
    expect(status(html)).toBe(
      "The preview expired or the Project changed. Preview again.",
    );
    expect(html).toContain(">Name</label>");
    expect(html).not.toContain(CRON_PREVIEW.routineId);
    expect(buttonOf(html, "Preview")).toBeDefined();
  });

  it("shows the fields that need a fix before the old failure", () => {
    const html = view({
      errors: { name: "Enter a name." },
      state: { reason: "offline", stage: "preview", status: "failed" },
    });
    expect(status(html)).toBe("Fix the marked fields, then preview again.");
  });
});

const nodeFor = (preview: CreatePreview) =>
  scriptedReads(
    answerWith({
      "routine.create.confirm": { result: CREATED },
      "routine.create.preview": { result: preview },
    }),
  );

const TEMPLATE = {
  executor: EXECUTOR_IDS.claudeCode,
  projectId: PROJECT,
  prompt: "Summarize the open issues.",
};

describe("the preview request", () => {
  it("sends the schedule, the template and the command ID", async () => {
    const { request, requests } = nodeFor(CRON_PREVIEW);
    const preview = await routineCreateRun(request).preview(
      draftOf(CRON_FORM),
      CALL,
    );
    expect(preview).toEqual(CRON_PREVIEW);
    expect(requests).toEqual([
      {
        messageId: "panel_test",
        method: "routine.create.preview",
        parameters: {
          commandId: "command_test",
          name: "Morning digest",
          schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
          template: TEMPLATE,
        },
      },
    ]);
  });

  it("sends an event schedule and reads back a preview with no next fires", async () => {
    const { request, requests } = nodeFor(EVENT_PREVIEW);
    const preview = await routineCreateRun(request).preview(
      draftOf(EVENT_FORM),
      CALL,
    );
    expect(requests[0]?.parameters).toMatchObject({
      schedule: { event: "session.stopped" },
    });
    expect(preview.nextFires).toEqual([]);
    expect("event" in preview.schedule).toBe(true);
  });

  it("rejects when the Node refuses the schedule", async () => {
    const { request } = scriptedReads(
      answerWith({
        "routine.create.preview": { refusal: "routine_schedule_invalid" },
      }),
    );
    await expect(
      routineCreateRun(request).preview(draftOf(CRON_FORM), CALL),
    ).rejects.toThrow();
  });
});

describe("the confirmation request", () => {
  it("sends the digest and the proof the preview returned, under the command ID of the preview", async () => {
    const { request, requests } = nodeFor(CRON_PREVIEW);
    const run = routineCreateRun(request);
    const draft = draftOf({ ...CRON_FORM, paused: true });
    const created = await run.confirm(
      draft,
      await run.preview(draft, CALL),
      CALL,
    );
    expect(created).toEqual(CREATED);
    expect(requests.map(({ method }) => method)).toEqual([
      "routine.create.preview",
      "routine.create.confirm",
    ]);
    expect(requests[1]?.parameters).toEqual({
      commandId: "command_test",
      inputDigest: CRON_PREVIEW.inputDigest,
      name: "Morning digest",
      paused: true,
      proof: CRON_PREVIEW.proof,
      schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
      template: TEMPLATE,
    });
  });
});
