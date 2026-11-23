import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandState } from "../../../command/index.js";
import { HostProvider } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import { GoalPanel, GoalView, type GoalViewProps } from "./goal.js";
import type { GoalChanged, ShownGoal } from "./operations.js";
import { changed, GOAL, nil } from "./testing/goal-fixtures.js";

const NONE: Loaded<ShownGoal> = { status: "ready", value: { goal: nil } };

const SET: Loaded<ShownGoal> = { status: "ready", value: { goal: GOAL } };

const view = (overrides: Partial<GoalViewProps> = {}): string =>
  renderToStaticMarkup(
    <GoalView
      change={{ status: "idle" }}
      goal={SET}
      mode="view"
      onChange={vi.fn()}
      onMode={vi.fn()}
      onReload={vi.fn()}
      onRetry={vi.fn()}
      {...overrides}
    />,
  );

/** The attributes of the button with this name, or undefined when there is none. */
const buttonOf = (html: string, name: string): string | undefined =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(html)?.[1];

const status = (html: string): string =>
  (/<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "").replaceAll(
    "&#x27;",
    "'",
  );

const done = (method: GoalChanged["method"]): CommandState<GoalChanged> => ({
  receipt: changed(method, "command_test"),
  status: "done",
});

describe("the goal while it reads", () => {
  it("says it is loading, shows no field, and has one h2", () => {
    const html = view({ goal: { status: "loading" } });
    expect(html).toContain("<h2>Goal</h2>");
    expect(html).toContain("Loading goal…");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<button");
  });
});

describe("a Session with no goal", () => {
  it("says No goal and offers a labelled field and Set goal", () => {
    const html = view({ goal: NONE });
    expect(html).toContain('<p class="empty">No goal</p>');
    const field = /<textarea[^>]*id="([^"]+)"[^>]*>/u.exec(html);
    expect(field).not.toBeNull();
    expect(html).toContain(`<label for="${field?.[1] ?? ""}">Goal</label>`);
    expect(buttonOf(html, "Set goal")).not.toContain("disabled");
    expect(html).not.toContain("Update goal");
    expect(html).not.toContain("Clear goal");
    expect(html).not.toContain("Edit goal");
    expect(html).toMatch(
      /<textarea[^>]*aria-invalid="false"[^>]*><\/textarea>/u,
    );
    expect(html).not.toContain("aria-describedby");
    expect(html).not.toContain('role="alert"');
  });
});

describe("a Session with a goal", () => {
  it("shows its text, revision and set time, and offers Edit goal and Clear goal", () => {
    const html = view();
    expect(html).toContain('<p class="goal-text">Ship the panel.</p>');
    expect(html).toContain("<dt>Revision</dt><dd>3</dd>");
    expect(html).toContain(
      '<dt>Set</dt><dd><time dateTime="2026-11-23T09:30:00.000Z">2026-11-23 09:30 UTC</time></dd>',
    );
    expect(html).not.toContain("No goal");
    expect(html).not.toContain("<textarea");
    expect(buttonOf(html, "Edit goal")).not.toContain("disabled");
    expect(buttonOf(html, "Clear goal")).not.toContain("disabled");
    expect(html).not.toContain("Set goal");
  });

  it("opens the text in a field labelled Goal with Update goal and Cancel on edit", () => {
    const html = view({ mode: "edit" });
    expect(html).toMatch(/<textarea[^>]*>Ship the panel\.<\/textarea>/u);
    expect(html).toContain(">Goal</label>");
    expect(buttonOf(html, "Update goal")).not.toContain("disabled");
    expect(buttonOf(html, "Cancel")).not.toContain("disabled");
    expect(html).not.toContain("Edit goal");
    expect(html).not.toContain("Set goal");
  });

  it("asks to confirm before a clear, and says what it does", () => {
    const html = view({ mode: "clear" });
    expect(html).toContain('aria-label="Confirm clearing the goal"');
    expect(html).toContain("Clear this goal?");
    expect(buttonOf(html, "Confirm clear")).not.toContain("disabled");
    expect(buttonOf(html, "Keep goal")).not.toContain("disabled");
    expect(html).not.toContain("Edit goal");
  });
});

describe("controls while the change is in flight", () => {
  it.each([
    ["a goal to edit or clear", {}, ["Edit goal", "Clear goal"]],
    ["an update", { mode: "edit" }, ["Update goal", "Cancel"]],
    ["a set", { goal: NONE }, ["Set goal"]],
    ["a clear", { mode: "clear" }, ["Confirm clear", "Keep goal"]],
  ] as const)("disables every control of %s", (_name, overrides, buttons) => {
    const html = view({ ...overrides, change: { status: "running" } });
    expect(html).toContain(
      '<p aria-live="polite" class="goal-status" data-status="running" role="status">Saving the goal…</p>',
    );
    expect(
      buttons.map((name) => buttonOf(html, name)?.includes("disabled")),
    ).toEqual(buttons.map(() => true));
    expect(html.match(/<button/gu)).toHaveLength(buttons.length);
    expect(html.match(/<textarea(?![^>]*disabled)/gu)).toBeNull();
  });
});

describe("after a change completes", () => {
  it.each([
    ["goal.set", "Goal set."],
    ["goal.update", "Goal updated."],
    ["goal.clear", "Goal cleared."],
  ] as const)("says what %s did", (method, words) => {
    expect(status(view({ change: done(method) }))).toBe(words);
  });

  it("shows no field and no control while the goal reads again, so no stale revision is sent", () => {
    const html = view({
      change: done("goal.set"),
      goal: { status: "loading" },
      mode: "edit",
    });
    expect(status(html)).toBe("Goal set.");
    expect(html).toContain("Loading goal…");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<button");
  });

  it("returns to the goal view, whatever mode the screen was in", () => {
    const html = view({ change: done("goal.update"), mode: "edit" });
    expect(html).not.toContain("<textarea");
    expect(buttonOf(html, "Edit goal")).not.toContain("disabled");
  });
});

const FAILURES = [
  [
    { reason: "conflict", status: "failed" },
    "The goal changed elsewhere. Reload it, then try again.",
    "Reload goal",
  ],
  [
    { reason: "unavailable", status: "failed" },
    "This Session's executor does not take a goal.",
    "",
  ],
  [
    { reason: "denied", status: "failed" },
    "This session may not change the goal.",
    "",
  ],
  [
    { reason: "offline", status: "failed" },
    "The Node did not answer, so the change may have applied. Try again to find out.",
    "Try again",
  ],
  [
    { code: "frame_invalid", reason: "unknown", status: "failed" },
    "The Node refused this goal text. It must not be empty and must fit the limit.",
    "",
  ],
  [
    { code: "storage_failed", reason: "unknown", status: "failed" },
    "The Node could not change the goal.",
    "",
  ],
] as const;

describe("a change that failed", () => {
  it.each(FAILURES)(
    "words %j and offers the recovery it allows",
    (failure, words, recovery) => {
      const html = view({ change: failure });
      expect(status(html)).toBe(words);
      expect(html).toContain('data-status="failed"');
      expect(html).not.toMatch(/storage_failed|frame_invalid/u);
      expect(
        ["Reload goal", "Try again"].filter(
          (name) => buttonOf(html, name) !== undefined,
        ),
      ).toEqual(recovery === "" ? [] : [recovery]);
    },
  );

  it("keeps the field and the draft's buttons usable after a failed update", () => {
    const html = view({
      change: { reason: "conflict", status: "failed" },
      mode: "edit",
    });
    expect(html).toMatch(/<textarea[^>]*>Ship the panel\.<\/textarea>/u);
    expect(buttonOf(html, "Update goal")).not.toContain("disabled");
  });
});

describe("a goal that could not be read", () => {
  it.each([
    ["unavailable", "Not on this Node yet", false],
    ["denied", "Not allowed", false],
    ["not_found", "Not found", false],
    ["offline", "Node not answering", true],
  ] as const)(
    "words a %s read, and offers no field",
    (fault, title, reload) => {
      const html = view({ goal: { status: fault } });
      expect(html).toContain(title);
      expect(html).not.toContain("<textarea");
      expect(html).not.toContain("Set goal");
      expect(buttonOf(html, "Reload goal") !== undefined).toBe(reload);
    },
  );
});

describe("the goal panel", () => {
  it("renders one h2 and loads under the host, asking nothing until it mounts", () => {
    const { host, requests } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <GoalPanel sessionId="session_01" />
      </HostProvider>,
    );
    expect(html.match(/<h2>/gu)).toHaveLength(1);
    expect(html).toContain("Loading goal…");
    expect(requests).toEqual([]);
  });
});
