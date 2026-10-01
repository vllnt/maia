import assert from "node:assert/strict";
import test from "node:test";

import {
  checkCommitMessage,
  commitText,
  commitTypes,
} from "./commit-message.mjs";

void test("accepts Conventional Commit subjects of every type", () => {
  commitTypes.forEach((type) => {
    assert.deepEqual(checkCommitMessage(`${type}: do the thing\n`), [], type);
  });
  [
    "feat(cli): add the status command",
    "fix(protocol,sdk): share the attachment credential",
    "refactor(scripts/hooks): split the pre-commit steps",
    "feat(protocol)!: rename the session operation",
    "chore!: drop Node 22",
  ].forEach((subject) => {
    assert.deepEqual(checkCommitMessage(`${subject}\n\nBody.\n`), [], subject);
  });
});

void test("accepts the subjects Git writes for merges, reverts and autosquash", () => {
  [
    "Merge branch 'feature' into main",
    "Merge pull request #2 from maiaos/feature",
    'Revert "feat(cli): add the status command"',
    'Reapply "feat(cli): add the status command"',
    "fixup! feat(cli): add the status command",
    "squash! fix(node): keep the socket path",
    "amend! docs: explain the gate",
  ].forEach((subject) => {
    assert.deepEqual(checkCommitMessage(subject), [], subject);
  });
});

void test("rejects other subjects with the format, types and examples", () => {
  [
    "update stuff",
    "Feat: capitalized type",
    "feat:missing space",
    "feat(): empty scope",
    "feat(cli) : space before colon",
    "feature: unknown type",
    "feat: ",
  ].forEach((subject) => {
    const problems = checkCommitMessage(subject);
    assert.match(problems[0] ?? "", /is not a Conventional Commit/u, subject);
    assert.ok(
      problems.some((line) => line.startsWith("examples: ")),
      subject,
    );
  });
});

void test("reads the subject Git keeps, ignoring comments and the verbose diff", () => {
  const message = [
    "# Please enter the commit message for your changes.",
    "",
    "fix(node): keep the socket path",
    "",
    "Body line.",
    "# On branch main",
    "# ------------------------ >8 ------------------------",
    "diff --git a/x b/x",
    "+update stuff",
  ].join("\n");
  assert.equal(
    commitText(message),
    "fix(node): keep the socket path\n\nBody line.",
  );
  assert.deepEqual(checkCommitMessage(message), []);
  assert.deepEqual(checkCommitMessage("# only a comment\n\n"), []);
});

void test("keeps the message in English", () => {
  const word = ["fich", "ier"].join("");
  assert.deepEqual(checkCommitMessage(`docs: describe the ${word} layout`), [
    `English only (AGENTS.md); French words: ${word}`,
  ]);
});
