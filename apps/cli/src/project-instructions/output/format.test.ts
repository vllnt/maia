import assert from "node:assert/strict";
import test from "node:test";

import * as Option from "effect/Option";

import { formatProjectInstructionsResult } from "./format.js";

/** The protocol's absent value, taken from `Option` so no `null` literal appears. */
const NONE = Option.getOrNull(Option.none());
const at = "2026-11-23T10:00:00.000Z";
const VALID_UNTIL = "2026-11-23T10:00:30.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const INPUT_DIGEST = `sha256:${"b".repeat(64)}`;
const PROJECT = "project_01";
const PROOF = "p".repeat(43);

const shown = (text: string) =>
  formatProjectInstructionsResult({
    command: "project.instructions.show",
    result: {
      instructions: {
        digest: DIGEST,
        projectId: PROJECT,
        revision: "2",
        text,
        updatedAt: at,
      },
      method: "project.instructions.show",
      projectId: PROJECT,
    },
  });

const previewed = (text: string) =>
  formatProjectInstructionsResult({
    command: "project.instructions.change.preview",
    result: {
      actorId: "actor_local_user",
      commandId: "command_1",
      expectedRevision: "2",
      inputDigest: INPUT_DIGEST,
      method: "project.instructions.change.preview",
      projectId: PROJECT,
      proof: PROOF,
      text,
      validUntil: VALID_UNTIL,
    },
  });

void test("shown instructions end in one line break, whether or not their text did", () => {
  const expected = `Revision: 2\nDigest:   ${DIGEST}\nUpdated:  ${at}\n\nShip it.\n`;
  assert.equal(shown("Ship it."), expected);
  assert.equal(shown("Ship it.\n"), expected);
});

void test("shown instructions keep their line breaks and tabs, and replace every other control character", () => {
  assert.match(
    shown("a\tb\nc\u0007d\u202Ee\n"),
    /\n\na\tb\nc\uFFFDd\uFFFDe\n$/u,
  );
});

void test("a Project without instructions says so, and cleared instructions say they are cleared", () => {
  assert.equal(
    formatProjectInstructionsResult({
      command: "project.instructions.show",
      result: {
        instructions: NONE,
        method: "project.instructions.show",
        projectId: PROJECT,
      },
    }),
    "No instructions.\n",
  );
  assert.match(shown(""), /\n\nThe instructions are cleared\.\n$/u);
});

void test("a preview names the Project, the revision it replaces, the command and its expiry, then the text, and never the proof", () => {
  const text = previewed("Ship it.\n");
  assert.equal(
    text,
    `${PROJECT}\texpected revision 2\tcommand=command_1\tvalid until ${VALID_UNTIL}\nShip it.\n`,
  );
  assert.equal(text.includes(PROOF), false);
  assert.match(previewed(""), /\nClears the instructions\.\n$/u);
});

void test("a confirmation is one line: Project, revision, digest, receipt and delivery", () => {
  assert.equal(
    formatProjectInstructionsResult({
      command: "project.instructions.change.confirm",
      result: {
        actorId: "actor_local_user",
        commandId: "command_1",
        delivery: "new",
        digest: DIGEST,
        expectedRevision: "2",
        inputDigest: INPUT_DIGEST,
        method: "project.instructions.change.confirm",
        projectId: PROJECT,
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "3",
          commandId: "command_1",
          createdAt: at,
          eventCursor: "3",
          method: "project.instructions.change.confirm",
          receiptId: "receipt_1",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: PROJECT, type: "project-instructions" },
          updatedAt: at,
        },
        revision: "3",
      },
    }),
    `${PROJECT}\trevision 3\t${DIGEST}\treceipt_1\tnew\n`,
  );
});
