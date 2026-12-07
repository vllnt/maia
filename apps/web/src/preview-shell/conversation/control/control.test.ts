import { describe, expect, it } from "vitest";

import {
  controlViewOf,
  IDLE,
  pauseLineOf,
  phaseAt,
  type ReadyPause,
} from "./control";

const PREVIEW: ReadyPause = {
  confirm: () => {
    // The view model reads the count alone.
  },
  status: "ready",
  turns: 2,
};

describe("controlViewOf", () => {
  it("shows nothing for an idle Session with no goal", () => {
    expect(controlViewOf({ ...IDLE, control: { stopped: false } }, false)).toBe(
      undefined,
    );
  });

  it("says Running while a turn runs, with Pause for a Session with an open goal", () => {
    expect(
      controlViewOf(
        { ...IDLE, control: { goal: "active", stopped: false } },
        true,
      ),
    ).toEqual({ action: "pause", busy: false, label: "Running" });
    expect(
      controlViewOf({ ...IDLE, control: { stopped: false } }, true),
    ).toEqual({ busy: false, label: "Running" });
  });

  it("says Paused with Resume for a paused goal, even while a person's turn runs", () => {
    expect(
      controlViewOf(
        { ...IDLE, control: { goal: "paused", stopped: false } },
        true,
      ),
    ).toEqual({ action: "resume", busy: false, label: "Paused" });
  });

  it("puts Stopped before Paused, with Resume", () => {
    expect(
      controlViewOf(
        { ...IDLE, control: { goal: "paused", stopped: true } },
        false,
      ),
    ).toEqual({ action: "resume", busy: false, label: "Stopped" });
  });

  it.each([true, false])(
    "keeps Resume pending while Node stopped state is %s",
    (stopped) => {
      expect(
        controlViewOf(
          {
            control: { stopped },
            phase: { kind: "resuming", sessionId: "session_one" },
          },
          false,
        ),
      ).toMatchObject({ busy: true, resuming: true });
    },
  );

  it("holds the confirm's count and the Node's refusal", () => {
    expect(
      controlViewOf(
        {
          control: { goal: "active", stopped: false },
          phase: { kind: "confirm", preview: PREVIEW },
        },
        true,
      ),
    ).toMatchObject({ action: "pause", confirm: 2 });
    expect(
      controlViewOf({ phase: { kind: "busy" }, problem: "No." }, false),
    ).toEqual({ busy: true, problem: "No." });
  });
});

describe("phaseAt", () => {
  it("drops a pending resume when the route moves to another Session", () => {
    expect(
      phaseAt(
        { kind: "resuming", revision: "9", sessionId: "session_one" },
        { revision: "1", sessionId: "session_two", starting: false },
      ),
    ).toBe(IDLE.phase);
  });

  it("holds Send through the resume reply and recovery until the page reaches the running revision", () => {
    const stopped = {
      revision: "8",
      sessionId: "session_one",
      starting: false,
    };
    const requesting = {
      kind: "resuming",
      sessionId: stopped.sessionId,
    } as const;
    expect(phaseAt(requesting, stopped)).toBe(requesting);

    const accepted = { ...requesting, revision: "9" };
    expect(phaseAt(accepted, stopped)).toBe(accepted);
    expect(
      phaseAt(accepted, { ...stopped, revision: "9", starting: true }),
    ).toBe(accepted);
    expect(phaseAt(accepted, { ...stopped, revision: "10" })).toBe(IDLE.phase);
  });
});

describe("pauseLineOf", () => {
  it("counts the open turns a pause stops", () => {
    expect(pauseLineOf(0)).toContain("Nothing runs now.");
    expect(pauseLineOf(1)).toContain("1 open turn stops.");
    expect(pauseLineOf(3)).toContain("3 open turns stop.");
  });
});
