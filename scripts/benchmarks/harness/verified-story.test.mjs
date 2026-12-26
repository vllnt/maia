import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import test from "node:test";

import { KPIS } from "../measure.mjs";
import { StoryFailure } from "../onboarding/drive.mjs";

import { verdictOf, verifierOf, verifyingStory } from "./verified-story.mjs";

void test("a verifier's pass passes the story", () => {
  assert.doesNotThrow(() => {
    verdictOf("audit-trail", {
      code: 0,
      stderr: "",
      stdout: '{"result":"pass","story":"audit-trail"}\n',
    });
  });
});

void test("a verifier that exits 0 without its own pass line fails the story", () => {
  /** @type {ReadonlyArray<readonly [string, string]>} */ ([
    ["", "no output"],
    ["not json\n", "no output"],
    ['{"result":"fail","story":"audit-trail"}\n', "other JSON"],
    ['{"result":"pass"}\n', "no story"],
    ['{"result":"pass","story":"secrets"}\n', "another story"],
    ['{"result":"unsupported","story":"audit-trail"}\n', "other JSON"],
  ]).forEach(([stdout, what]) => {
    assert.throws(
      () => {
        verdictOf("audit-trail", { code: 0, stderr: "", stdout });
      },
      (error) =>
        error instanceof StoryFailure &&
        error.message.includes(
          "the audit-trail verifier exited 0 without its pass line",
        ),
      what,
    );
  });
});

void test("a verifier failure fails the story in the verifier's words", () => {
  assert.throws(
    () => {
      verdictOf("confirm-before-change", {
        code: 1,
        stderr: "",
        stdout:
          '{"reason":"0 archive receipts, not 1","result":"fail","story":"confirm-before-change"}\n',
      });
    },
    (error) =>
      error instanceof StoryFailure &&
      error.message ===
        "the confirm-before-change verifier: 0 archive receipts, not 1",
  );
});

void test("a verifier that cannot judge, or crashes, blocks the story", () => {
  [
    [
      3,
      '{"reason":"no fixture","result":"unsupported","story":"audit-trail"}\n',
      "",
    ],
    [1, "", "TypeError: boom"],
    [137, "", ""],
  ].forEach(([code, stdout, stderr]) => {
    assert.throws(
      () => {
        verdictOf("audit-trail", {
          code: Number(code),
          stderr: String(stderr),
          stdout: String(stdout),
        });
      },
      (error) => error instanceof Error && !(error instanceof StoryFailure),
    );
  });
});

void test("each verified story's KPI runs its own verifier", () => {
  const verified = Object.entries(KPIS).flatMap(([id, { measure }]) => {
    const story = verifyingStory(measure);
    return story === undefined ? [] : [/** @type {const} */ ([id, story])];
  });
  assert.ok(verified.length >= 20, "the verified KPIs");
  verified.forEach(([id, story]) => {
    assert.equal(story, id);
    assert.ok(existsSync(verifierOf(id)), id);
  });
});

void test("a secrets run's verdict names no value: its reason comes from the verifier's own line alone, and one holding part of a value reads as such", () => {
  const value = `fake-echo-${"0c".repeat(9)}`;
  const hex = Buffer.from(value).toString("hex");
  /** @type {ReadonlyArray<readonly [number, string, string]>} */ ([
    [2, "", `TypeError: cannot read ${hex}`],
    [
      1,
      `{"reason":"saw ${value.slice(0, 20)}","result":"fail","story":"secrets-echo"}\n`,
      "",
    ],
    [
      0,
      `{"result":"pass","story":"secrets-echo","note":"${value.slice(-12)}"}\nextra ${value.slice(-12)}\n`,
      "",
    ],
  ]).forEach(([code, stdout, stderr]) => {
    assert.throws(
      () => {
        verdictOf("secrets-echo", { code, stderr, stdout }, [value]);
      },
      (error) =>
        error instanceof Error &&
        ![hex, value.slice(0, 20), value.slice(-12)].some((part) =>
          error.message.includes(part),
        ),
      String(code),
    );
  });
});
