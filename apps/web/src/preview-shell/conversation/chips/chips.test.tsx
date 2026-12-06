import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GOAL } from "../../../testing/goal-fixtures";

import { GoalChipFace, GoalSheet } from "./goal-chip";
import { ChipRow } from "./row";
import { StateChips, stateChipsOf } from "./state-chips";

const ignore = () => {
  // The markup alone is under test.
};

describe("the state chips", () => {
  it("show nothing for an idle or working turn with no queue", () => {
    expect(stateChipsOf({ kind: "idle" }, 0)).toEqual([]);
    expect(stateChipsOf({ kind: "working" }, 0)).toEqual([]);
  });

  it("name a question, an approval and the queue, each with where it jumps", () => {
    expect(
      stateChipsOf({ kind: "question", question: "Which branch?" }, 2),
    ).toEqual([
      { jump: "turn", label: "Question for you" },
      { jump: "queue", label: "2 queued" },
    ]);
    expect(
      stateChipsOf(
        {
          kind: "question",
          question: "Run the deploy?",
          wait: { kind: "approval", requestId: "request_1" },
        },
        0,
      ),
    ).toEqual([{ jump: "turn", label: "Approval for you" }]);
  });

  it("name the wait by its kind, whether or not it holds a request", () => {
    const labelOf = (kind: "approval" | "plan" | "question") =>
      stateChipsOf(
        { kind: "question", question: "Go on?", wait: { kind } },
        0,
      )[0]?.label;
    const kinds = ["approval", "plan", "question"] as const;
    expect(kinds.map((kind) => labelOf(kind))).toEqual([
      "Approval for you",
      "Plan for you",
      "Question for you",
    ]);
    expect(
      stateChipsOf(
        {
          kind: "question",
          question: "Which branch?",
          wait: { kind: "question", requestId: "request_2" },
        },
        0,
      ),
    ).toEqual([{ jump: "turn", label: "Question for you" }]);
  });

  it("render each chip as a button with its label", () => {
    const markup = renderToStaticMarkup(
      <StateChips
        chips={[{ jump: "queue", label: "3 queued" }]}
        onJump={ignore}
      />,
    );
    expect(markup).toMatch(/^<button[^>]*type="button"/u);
    expect(markup).toContain("3 queued");
  });
});

describe("the chip row", () => {
  it("is one labelled line of 44 px chips that turns compact from the desktop width", () => {
    const markup = renderToStaticMarkup(
      <ChipRow>
        <GoalChipFace expanded={false} goal={GOAL} onPress={ignore} />
      </ChipRow>,
    );
    expect(markup).toContain('aria-label="Session at a glance"');
    expect(markup).toContain("overflow-x-auto");
    expect(markup).not.toMatch(/class="(?:[^"]* )?flex-wrap[ "]/u);
    expect(markup).toContain("h-11");
    expect(markup).toContain("min-[1100px]:h-8");
  });

  it("lets the goal chip give way before a state chip", () => {
    const goal = renderToStaticMarkup(
      <GoalChipFace expanded={false} goal={GOAL} onPress={ignore} />,
    );
    const state = renderToStaticMarkup(
      <StateChips
        chips={[{ jump: "queue", label: "1 queued" }]}
        onJump={ignore}
      />,
    );
    const keepsSize = /^<button[^>]*class="(?:[^"]* )?shrink-0[ "]/u;
    expect(goal).not.toMatch(keepsSize);
    expect(goal).toMatch(/^<button[^>]*class="[^"]*min-w-24/u);
    expect(state).toMatch(keepsSize);
  });
});

describe("the goal chip", () => {
  it("shows the goal on one truncated line, named for a screen reader", () => {
    const markup = renderToStaticMarkup(
      <GoalChipFace expanded={false} goal={GOAL} onPress={ignore} />,
    );
    expect(markup).toContain('aria-label="Goal: Ship the slice."');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('<span class="truncate">Ship the slice.</span>');
  });

  it("offers a quiet Set goal for a Session with none", () => {
    const markup = renderToStaticMarkup(
      <GoalChipFace expanded={false} goal={null} onPress={ignore} />,
    );
    expect(markup).toContain('aria-label="Set goal"');
    expect(markup).toContain("border-dashed");
  });

  it("opens a sheet with the full text, Save and Cancel", () => {
    const markup = renderToStaticMarkup(
      <GoalSheet
        busy={false}
        onCancel={ignore}
        onChange={ignore}
        onRebase={ignore}
        onSave={ignore}
        text="Ship the slice."
        title="Edit the goal"
      />,
    );
    expect(markup).toContain('aria-label="Edit the goal"');
    expect(markup).toContain("data-sheet");
    expect(markup).toContain("Ship the slice.</textarea>");
    expect(markup).toContain("Save goal");
    expect(markup).toContain("Cancel");
  });

  it("shows the Node's refusal and the goal as it stands, and offers to edit that one instead of saving over it", () => {
    const markup = renderToStaticMarkup(
      <GoalSheet
        busy={false}
        moved="Ship the slice and its docs."
        onCancel={ignore}
        onChange={ignore}
        onRebase={ignore}
        onSave={ignore}
        problem="The goal changed since you read it."
        text="Ship it."
        title="Edit the goal"
      />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("The goal changed since you read it.");
    expect(markup).toContain("Ship the slice and its docs.");
    expect(markup).toContain("Edit the current goal");
    expect(markup).not.toContain("Save goal");
  });
});
