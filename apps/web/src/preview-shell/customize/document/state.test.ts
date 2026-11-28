import { describe, expect, it } from "vitest";

import type { Change } from "./changes";
import { DEFAULT_CONFIG } from "./schema";
import {
  type CustomizeState,
  discard,
  keep,
  MAX_HISTORY,
  NOTHING_SAVED,
  stage,
  stateOf,
  undo,
  viewOf,
} from "./state";

const COMPACT: Change = { density: "compact", kind: "set-density" };
const ROUND: Change = { kind: "set-radius", radius: "round" };

const start = stateOf(NOTHING_SAVED);
const byPerson = (state: CustomizeState, ...changes: readonly Change[]) =>
  stage(state, { by: "person", changes });

describe("a person's customisation", () => {
  it("previews a change without saving it", () => {
    const previewed = byPerson(start, COMPACT);
    expect(viewOf(previewed).theme.density).toBe("compact");
    expect(previewed.saved).toBe(NOTHING_SAVED);
    expect(previewed.draft?.changes).toStrictEqual([COMPACT]);
  });

  it("stacks changes in one preview, and one Keep saves them as one history entry", () => {
    const kept = keep(byPerson(byPerson(start, COMPACT), ROUND), 1000);
    expect(kept.draft).toBeUndefined();
    expect(kept.saved.config.theme).toMatchObject({
      density: "compact",
      radius: "round",
    });
    expect(kept.saved.history).toStrictEqual([
      {
        at: 1000,
        before: DEFAULT_CONFIG,
        by: "person",
        changes: [COMPACT, ROUND],
      },
    ]);
  });

  it("discards a preview and shows the saved document again", () => {
    const discarded = discard(byPerson(start, COMPACT));
    expect(discarded.draft).toBeUndefined();
    expect(viewOf(discarded)).toBe(DEFAULT_CONFIG);
  });

  it("clears the preview when the changes lead back to the saved document", () => {
    const back = byPerson(byPerson(start, COMPACT), {
      density: "comfortable",
      kind: "set-density",
    });
    expect(back.draft).toBeUndefined();
  });

  it("refuses an unsound change: the preview stays as it was and the reason shows", () => {
    const previewed = byPerson(start, COMPACT);
    const refused = byPerson(previewed, {
      hue: "red",
      kind: "set-status-hue",
      status: "running",
    });
    expect(refused.refusal).toBe(
      'status "running" cannot share the hue of "failed" (red)',
    );
    expect(refused.draft).toStrictEqual(previewed.draft);
    expect(byPerson(refused, ROUND).refusal).toBeUndefined();
  });

  it("records who asked and in which words when the assistant proposed", () => {
    const kept = keep(
      stage(start, {
        by: "assistant",
        changes: [COMPACT],
        request: "make the sidebar denser",
      }),
      5,
    );
    expect(kept.saved.history[0]).toMatchObject({
      by: "assistant",
      request: "make the sidebar denser",
    });
  });

  it("undoes the last kept change, one at a time, back to the default", () => {
    const twice = keep(byPerson(keep(byPerson(start, COMPACT), 1), ROUND), 2);
    const once = undo(twice);
    expect(once.saved.config.theme).toMatchObject({
      density: "compact",
      radius: "soft",
    });
    expect(undo(once).saved).toStrictEqual(NOTHING_SAVED);
    expect(undo(undo(once)).saved).toStrictEqual(NOTHING_SAVED);
  });

  it("resets through a preview like any change, and the reset can be undone", () => {
    const custom = keep(byPerson(start, COMPACT, ROUND), 1);
    const reset = keep(byPerson(custom, { kind: "reset" }), 2);
    expect(reset.saved.config).toStrictEqual(DEFAULT_CONFIG);
    expect(undo(reset).saved.config).toStrictEqual(custom.saved.config);
  });

  it("keeps the last 30 entries of the history", () => {
    const many = Array.from({ length: MAX_HISTORY + 5 }, (_, at) => at).reduce(
      (state, at) =>
        keep(
          byPerson(state, {
            density: at % 2 === 0 ? "compact" : "comfortable",
            kind: "set-density",
          }),
          at,
        ),
      start,
    );
    expect(many.saved.history).toHaveLength(MAX_HISTORY);
    expect(many.saved.history.at(-1)?.at).toBe(MAX_HISTORY + 4);
  });

  it("does nothing on Keep with no preview", () => {
    expect(keep(start, 1)).toBe(start);
  });
});
