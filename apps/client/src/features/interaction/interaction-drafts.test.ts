import assert from "node:assert/strict";
import test from "node:test";

import {
  draftFor,
  hasDraft,
  type InteractionDrafts,
  toggleOption,
  updateDraft,
} from "./interaction-drafts.ts";

void test("question drafts preserve literal text and explicit frozen-option choices", () => {
  const initial: InteractionDrafts = new Map();
  const question = {
    interactionId: "interaction_01",
    kind: "question",
  } as const;
  assert.deepEqual(draftFor(initial, question), { kind: "text", value: "" });
  const answer = {
    kind: "text",
    value: "<script>not code</script>\nLiteral answer",
  } as const;
  const changed = updateDraft(initial, question.interactionId, answer);
  assert.equal(initial.size, 0);
  assert.deepEqual(draftFor(changed, question), answer);
  const selection = toggleOption({ kind: "selection", optionIds: [] }, "yes");
  assert.equal(hasDraft(selection), true);
  assert.deepEqual(toggleOption(selection, "yes"), {
    kind: "selection",
    optionIds: [],
  });
  assert.equal(hasDraft({ kind: "text", value: "" }), false);
});
void test("local draft retention refuses a ninth question without dropping existing text", () => {
  const before = Array.from(
    { length: 8 },
    (_, n) => n,
  ).reduce<InteractionDrafts>(
    (drafts, n) =>
      updateDraft(drafts, `interaction_${String(n)}`, {
        kind: "text",
        value: "Keep this draft",
      }),
    new Map(),
  );
  const drafts = updateDraft(before, "interaction_09", {
    kind: "text",
    value: "Overflow",
  });
  assert.equal(drafts, before);
  assert.equal(drafts.size, 8);
  assert.equal(
    updateDraft(drafts, "interaction_0", { kind: "text", value: "Changed" })
      .size,
    8,
  );
});
