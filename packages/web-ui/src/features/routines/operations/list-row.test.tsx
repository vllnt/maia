import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandFailure, CommandState } from "../../../command/index.js";
import {
  agentId,
  makeFire,
  makeRoutine,
} from "../../../testing/fixture-node.js";
import {
  activeRoutine,
  inactiveRoutine,
  pauseResult,
  resumeResult,
} from "../testing/transition-result.js";

import {
  agentLabel,
  executorFact,
  failureText,
  pausedReasonLabel,
  type RoutineFacts,
  type RoutineRowProps,
  RoutineRowView,
  type RoutineTemplateFacts,
  scheduleLabel,
  targetLabel,
  type TransitionReceipt,
} from "./list-row.js";

const IDLE: CommandState<TransitionReceipt> = { status: "idle" };

const status = (html: string): string =>
  /<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "";

/** The Routine as an Agent owns it: the template of the fixture without its executor, with `template` on top. */
const ownedBy = (
  template: Partial<RoutineTemplateFacts>,
  routine: RoutineFacts = activeRoutine(),
): RoutineFacts => {
  const { executor, ...rest } = routine.template;
  return { ...routine, template: { ...rest, ...template } };
};

const fact = (label: string, value: string) =>
  `<dt>${label}</dt><dd>${value}</dd>`;

const rowHtml = (props: Partial<RoutineRowProps> = {}) =>
  renderToStaticMarkup(
    <ul>
      <RoutineRowView
        onChange={vi.fn()}
        routine={activeRoutine()}
        state={IDLE}
        {...props}
      />
    </ul>,
  );

describe("the label of a schedule", () => {
  it("is the expression and time zone of a cron schedule", () => {
    expect(
      scheduleLabel({ expression: "0 9 * * 1", timezone: "Europe/Paris" }),
    ).toBe("0 9 * * 1 (Europe/Paris)");
  });

  it("names the event kind of an event schedule", () => {
    expect(scheduleLabel({ event: "interaction.answered" })).toBe(
      "On event interaction.answered",
    );
  });

  it("names the instant of a once schedule", () => {
    expect(scheduleLabel({ at: "2026-10-05T09:00:00.000Z" })).toBe(
      "Once at 2026-10-05T09:00:00.000Z",
    );
  });

  it("names the step and the start of an interval schedule", () => {
    expect(
      scheduleLabel({
        everyMinutes: 90,
        startsAt: "2026-10-01T06:00:00.000Z",
      }),
    ).toBe("Every 90 min from 2026-10-01T06:00:00.000Z");
  });
});

describe("the executor of a Routine", () => {
  it("is the executor, else not set, and no fact when the Agent supplies the route", () => {
    const { template } = makeRoutine(1);
    expect(executorFact(template)).toEqual([["Executor", "codex-cli"]]);
    const { executor, ...withoutExecutor } = template;
    expect(executorFact({ ...withoutExecutor, agentId: "agent_01" })).toEqual(
      [],
    );
    expect(executorFact(withoutExecutor)).toEqual([["Executor", "Not set"]]);
  });
});

describe("the Agent of a Routine", () => {
  it("is its name when known, else its identifier, else None", () => {
    const names = new Map([[agentId(1), "Reviewer 1"]]);
    expect(agentLabel({ agentId: agentId(1) }, names)).toBe("Reviewer 1");
    expect(agentLabel({ agentId: agentId(2) }, names)).toBe(agentId(2));
    expect(agentLabel({}, names)).toBe("None");
  });
});

describe("the target of a Routine", () => {
  it("is a new Session per run when the mode is new or absent", () => {
    expect(targetLabel({})).toBe("New Session per run");
    expect(targetLabel({ mode: "new" })).toBe("New Session per run");
  });

  it("is the home Session of the Agent in continue mode", () => {
    expect(targetLabel({ mode: "continue" })).toBe("Agent's home Session");
  });

  it("is the named Session in session mode", () => {
    expect(targetLabel({ mode: "session", sessionId: "session_01" })).toBe(
      "Session session_01",
    );
    expect(targetLabel({ mode: "session" })).toBe("A named Session");
  });
});

describe("the reason a Routine is paused", () => {
  it("words the two reasons the Node gives, and shows any other code as it came", () => {
    expect(pausedReasonLabel("target_archived")).toBe(
      "Its target Session is archived.",
    );
    expect(pausedReasonLabel("target_missing")).toBe(
      "Its target Session is gone.",
    );
    expect(pausedReasonLabel("target_moved")).toBe("target_moved");
  });
});

describe("a Routine row", () => {
  it("shows the name, state, schedule, next fire and executor", () => {
    const html = rowHtml();
    expect(html).toContain("<h2>Routine 1</h2>");
    expect(html).toContain("active");
    expect(html).toContain("*/15 * * * * (UTC)");
    expect(html).toContain("Next fire");
    expect(html).toContain(
      '<time dateTime="2026-10-02T12:05:00.000Z">2026-10-02 12:05 UTC</time>',
    );
    expect(html).toContain("codex-cli");
  });

  it("names an event schedule by the kind of event", () => {
    const html = rowHtml({
      routine: {
        ...activeRoutine(),
        schedule: { event: "interaction.answered" },
      },
    });
    expect(html).toContain("On event interaction.answered");
    expect(html).not.toContain("(UTC)");
  });

  it("names a once and an interval schedule by their instants", () => {
    expect(
      rowHtml({
        routine: {
          ...activeRoutine(),
          schedule: { at: "2026-10-05T09:00:00.000Z" },
        },
      }),
    ).toContain("Once at 2026-10-05T09:00:00.000Z");
    expect(
      rowHtml({
        routine: {
          ...activeRoutine(),
          schedule: { everyMinutes: 90, startsAt: "2026-10-01T06:00:00.000Z" },
        },
      }),
    ).toContain("Every 90 min from 2026-10-01T06:00:00.000Z");
  });

  it("shows no next fire for a Routine that is not active", () => {
    expect(rowHtml({ routine: inactiveRoutine("paused") })).not.toContain(
      "Next fire",
    );
  });

  it("shows the three latest runs, or says there are none or not read yet", () => {
    const fires = [1, 2, 3, 4, 5].map((value) => makeFire(value, 1));
    expect(rowHtml({ fires }).match(/<li>/gu)).toHaveLength(1 + 3);
    expect(rowHtml({ fires: [] })).toContain("No runs yet.");
    expect(rowHtml()).toContain("Runs not loaded yet.");
  });
});

describe("the Agent and target of a row", () => {
  it("shows the name of the Agent that owns the Routine, and its target", () => {
    const html = rowHtml({
      agentNames: new Map([[agentId(1), "Reviewer 1"]]),
      routine: ownedBy({ agentId: agentId(1), mode: "continue" }),
    });
    expect(html).toContain(fact("Agent", "Reviewer 1"));
    expect(html).toContain(fact("Target", "Agent&#x27;s home Session"));
    expect(html).not.toContain(">Executor<");
  });

  it("shows the identifier of an Agent whose name is not known", () => {
    const routine = ownedBy({ agentId: agentId(2) });
    expect(rowHtml({ routine })).toContain(fact("Agent", agentId(2)));
    expect(
      rowHtml({ agentNames: new Map([[agentId(1), "Reviewer 1"]]), routine }),
    ).toContain(fact("Agent", agentId(2)));
  });

  it("says None for a Routine without an Agent, and a new Session per run", () => {
    const html = rowHtml();
    expect(html).toContain(fact("Agent", "None"));
    expect(html).toContain(fact("Target", "New Session per run"));
  });

  it("shows each target: a new Session, the home Session, or a named Session", () => {
    expect(rowHtml({ routine: ownedBy({ mode: "new" }) })).toContain(
      fact("Target", "New Session per run"),
    );
    expect(
      rowHtml({ routine: ownedBy({ agentId: agentId(1), mode: "continue" }) }),
    ).toContain(fact("Target", "Agent&#x27;s home Session"));
    expect(
      rowHtml({
        routine: ownedBy({
          agentId: agentId(1),
          mode: "session",
          sessionId: "session_01",
        }),
      }),
    ).toContain(fact("Target", "Session session_01"));
  });
});

const pausedFor = (pausedReason?: string): RoutineFacts => ({
  ...inactiveRoutine("paused"),
  ...(pausedReason === undefined ? {} : { pausedReason }),
});

describe("why a row is paused", () => {
  it.each([
    ["target_archived", "Its target Session is archived."],
    ["target_missing", "Its target Session is gone."],
    ["target_moved", "target_moved"],
  ])("says why for the reason %s", (code, words) => {
    expect(rowHtml({ routine: pausedFor(code) })).toContain(
      fact("Paused because", words),
    );
  });

  it("says nothing when the Node gave no reason", () => {
    expect(rowHtml({ routine: pausedFor() })).not.toContain("Paused because");
  });

  it("says nothing for an active Routine", () => {
    expect(
      rowHtml({
        routine: { ...activeRoutine(), pausedReason: "target_archived" },
      }),
    ).not.toContain("Paused because");
  });
});

describe("the pause and resume button of a row", () => {
  it("offers Pause on an active Routine and no Resume", () => {
    const html = rowHtml();
    expect(html).toContain('aria-label="Pause Routine 1"');
    expect(html).toContain(">Pause</button>");
    expect(html).not.toContain("Resume");
  });

  it("offers Resume on a paused Routine and no Pause", () => {
    const html = rowHtml({ routine: inactiveRoutine("paused") });
    expect(html).toContain('aria-label="Resume Routine 1"');
    expect(html).not.toContain("Pause");
  });

  it("offers no button on a disabled Routine", () => {
    expect(rowHtml({ routine: inactiveRoutine("disabled") })).not.toContain(
      "<button",
    );
  });

  it("is disabled while a command runs, and says so", () => {
    const html = rowHtml({ state: { status: "running" } });
    expect(html).toContain('disabled=""');
    expect(html).toContain("Sending the change…");
  });

  it("is enabled when idle", () => {
    expect(rowHtml()).not.toContain("disabled");
  });
});

describe("the status line of a row", () => {
  it("is a live region, empty before any command", () => {
    expect(rowHtml()).toMatch(
      /<p aria-live="polite" class="routine-status" data-status="idle" role="status"><\/p>/u,
    );
  });

  it.each<[CommandFailure, string]>([
    [{ reason: "conflict" }, "Changed on the Node; reload and try again."],
    [{ reason: "denied" }, "This session may not change Routines."],
    [
      { reason: "offline" },
      "The Node did not answer. The change may have applied; check the list before trying again.",
    ],
    [{ reason: "unavailable" }, "This Node does not offer this change yet."],
    [
      { code: "storage_failed", reason: "unknown" },
      "The Node could not make this change.",
    ],
    [
      { code: "path_invalid", reason: "invalid" },
      "The Node could not make this change.",
    ],
  ])("words a failed command (%j) for the person", (failure, words) => {
    expect(failureText(failure)).toBe(words);
    const html = rowHtml({ state: { ...failure, status: "failed" } });
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-status="failed"');
    expect(html).toContain(words);
  });

  it("says nothing of a confirmed change once the list shows a later revision", () => {
    const html = rowHtml({
      routine: activeRoutine("3"),
      state: { receipt: pauseResult("command_01", "2"), status: "done" },
    });
    expect(html).not.toContain("Paused.");
    expect(html).toContain('data-status="idle"');
    expect(status(html)).toBe("");
    const resumed = rowHtml({
      routine: inactiveRoutine("paused", "4"),
      state: { receipt: resumeResult("command_02", "3"), status: "done" },
    });
    expect(resumed).not.toContain("Resumed.");
  });

  it("keeps the words of a confirmed change while the list shows the same revision", () => {
    const html = rowHtml({
      routine: inactiveRoutine("paused", "2"),
      state: { receipt: pauseResult("command_01", "2"), status: "done" },
    });
    expect(html).toContain("Paused.");
    expect(html).toContain('data-status="done"');
  });

  it("says Paused or Resumed once the Node confirmed", () => {
    expect(
      rowHtml({
        routine: inactiveRoutine("paused", "2"),
        state: { receipt: pauseResult("command_01"), status: "done" },
      }),
    ).toContain("Paused.");
    expect(
      rowHtml({
        state: { receipt: resumeResult("command_02"), status: "done" },
      }),
    ).toContain("Resumed.");
  });
});
