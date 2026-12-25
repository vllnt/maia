import { EXECUTOR_IDS, MIN_ROUTINE_INTERVAL_MINUTES } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { agentId } from "../../../testing/fixture-node.js";
import type { RoutineForm } from "../operations/index.js";

import {
  CREATED,
  CRON_FORM,
  CRON_PREVIEW,
  EVENT_FORM,
  EVENT_PREVIEW,
  view,
} from "./testing/fixture.js";
import type { CreateRoutineViewProps } from "./view.js";

const NO_AGENT_OPTION = ["", "No Agent (runs an executor)"] as const;

const AGENT_FORM: RoutineForm = { ...CRON_FORM, agentId: agentId(1) };

/** The attributes of the button with this name, or undefined when there is none. */
const buttonOf = (html: string, name: string): string | undefined =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(html)?.[1];

const status = (html: string): string =>
  /<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "";

/** The tag of the radio with this name and value, whatever the order of its attributes. */
const radioOf = (html: string, name: string, value: string): string =>
  Array.from(html.matchAll(/<input[^>]*>/gu), ([tag]) => tag).find(
    (tag) => tag.includes(`name="${name}"`) && tag.includes(`value="${value}"`),
  ) ?? "";

/** The value and words of each option of the select with this id. */
const optionsOf = (
  html: string,
  id: string,
): readonly (readonly [string, string])[] => {
  const select =
    new RegExp(`<select[^>]*id="${id}"[^>]*>(.*?)</select>`, "su").exec(
      html,
    )?.[1] ?? "";
  return Array.from(
    select.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/gu),
    ([, value = "", words = ""]): readonly [string, string] => [value, words],
  );
};

describe("the form", () => {
  it("labels every field of a cron Routine and offers the executors a Routine can use", () => {
    const html = view();
    [
      "Name",
      "Owning Agent",
      "Executor",
      "Prompt",
      "Cron expression",
      "Time zone",
    ].forEach((label) => {
      expect(html).toContain(`>${label}</label>`);
    });
    expect(html).toContain("<legend>Schedule</legend>");
    expect(html).toContain("<span>Cron</span>");
    expect(html).toContain("<span>Event</span>");
    expect(html).toContain("<span>Create paused</span>");
    expect(html).toContain(`value="${EXECUTOR_IDS.claudeCode}"`);
    expect(html).toContain(`value="${EXECUTOR_IDS.codex}"`);
    expect(html).not.toContain("Event kind");
    expect(html).not.toContain("<legend>Target</legend>");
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

describe("the owner of the Routine", () => {
  it("offers no Agent first, then the Agents of the Project by name", () => {
    expect(optionsOf(view(), "routine-agent")).toEqual([
      NO_AGENT_OPTION,
      [agentId(1), "Reviewer 1"],
      [agentId(2), "Reviewer 2"],
    ]);
  });

  it("asks for an executor and no target while no Agent is chosen", () => {
    const html = view();
    expect(html).toContain(">Executor</label>");
    expect(optionsOf(html, "routine-executor").map(([value]) => value)).toEqual(
      [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex],
    );
    expect(html).not.toContain("Target");
    expect(html).toContain('<option value="" selected="">');
  });

  it("hides the executor and asks for a target once an Agent is chosen", () => {
    const html = view({ form: AGENT_FORM });
    expect(html).toContain(
      `<option value="${agentId(1)}" selected="">Reviewer 1</option>`,
    );
    expect(html).not.toContain("Executor");
    expect(html).toContain("<legend>Target</legend>");
    expect(html).toContain("<span>New Session per run</span>");
    expect(html).toContain("<span>Agent&#x27;s home Session</span>");
    expect(radioOf(html, "routine-target", "new")).toContain('checked=""');
    expect(radioOf(html, "routine-target", "continue")).not.toContain(
      "checked",
    );
  });

  it("checks the Agent's home Session when the person chose it", () => {
    const html = view({ form: { ...AGENT_FORM, mode: "continue" } });
    expect(radioOf(html, "routine-target", "continue")).toContain('checked=""');
    expect(radioOf(html, "routine-target", "new")).not.toContain("checked");
  });

  it("offers only no Agent until the Node lists the Agents, without a hint", () => {
    const html = view({ agents: { agents: [], failed: false } });
    expect(optionsOf(html, "routine-agent")).toEqual([NO_AGENT_OPTION]);
    expect(html).not.toContain("could not be read");
  });

  it("offers only no Agent and says so when the Agents could not be read", () => {
    const html = view({ agents: { agents: [], failed: true } });
    expect(optionsOf(html, "routine-agent")).toEqual([NO_AGENT_OPTION]);
    expect(html).toContain(
      '<p class="routine-hint" id="routine-agent-hint">The Agents of this Project could not be read.</p>',
    );
    expect(html).toMatch(
      /<select[^>]*aria-describedby="routine-agent-hint"[^>]*id="routine-agent"/u,
    );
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

  it("names no Agent and no target, which the Node does not return", () => {
    const html = view({
      form: AGENT_FORM,
      state: { preview: CRON_PREVIEW, status: "previewed" },
    });
    expect(html).not.toContain("Agent");
    expect(html).not.toContain("Target");
    expect(html).not.toContain("Reviewer 1");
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
      onPreview({ code: "home_session_unavailable", reason: "invalid" }),
      "This Agent has no home Session yet. Choose New Session per run, or start the Agent first.",
    ],
    [
      onPreview({ code: "home_session_unavailable", reason: "unknown" }),
      "This Agent has no home Session yet. Choose New Session per run, or start the Agent first.",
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
