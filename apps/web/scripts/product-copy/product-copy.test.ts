import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import { retiredWordOf, STATE_WORDS } from "../../src/words/words.ts";

import { internalCodeOf, oneWord } from "./product-copy.ts";

/** The one-word rule's messages for a snippet of a screen's source. */
const oneWordErrors = (code: string): readonly string[] =>
  new Linter({ configType: "flat" })
    .verify(code, [
      {
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { copy: { rules: { ["one-word"]: oneWord } } },
        rules: { ["copy/one-word"]: "error" },
      },
    ])
    .map(({ message }) => message);

describe("one word per state in a screen's copy", () => {
  it("fails on each retired synonym the review found and names the word to use", () => {
    const errors = oneWordErrors(
      [
        'const a = "Stopped on an error";',
        'const b = "Ready for your next message";',
        'const c = { idle: "Idle" };',
        "const d = <span>Add agent</span>;",
        'const e = { label: "Organisation" };',
      ].join("\n"),
    );
    expect(errors).toHaveLength(5);
    expect(errors[0]).toContain('Use "Failed" as a badge');
    expect(errors[1]).toContain('Use "Ready"');
    expect(errors[3]).toContain('Use "New Agent"');
    expect(errors.every((error) => error.includes("STATE_WORDS"))).toBe(true);
  });

  it("passes the shared words and prose that merely contains a retired one", () => {
    expect(
      oneWordErrors(
        [
          `const a = ${JSON.stringify(Object.values(STATE_WORDS))};`,
          'const b = "No install is open, so the updater sits idle.";',
          'const c = "New Agent";',
        ].join("\n"),
      ),
    ).toEqual([]);
    expect(retiredWordOf("Idle")?.use).toBe(`"${STATE_WORDS.ready}"`);
    expect(retiredWordOf("Ready")).toBeUndefined();
  });
});

describe("internal codes in product copy", () => {
  it("finds gap ids and operation ids the review found on screen", () => {
    expect(
      [
        "a list of its receipts with the person or Agent behind each (G07)",
        "Not reported yet (G12)",
        "Needs turn ids (G03: turnId on session.history.read, turn.list).",
        "Opening one from Maia needs pr.create (WT5).",
        "The You and Workspace levels need SK-7.",
        "CPU, RAM, disk: not streamed yet (M-2)",
        "until the Node keeps it (N3).",
        "This Node has no code-host connection yet (connection.github.create).",
      ].map(internalCodeOf),
    ).toEqual([
      "(G07",
      "(G12",
      "(G03",
      "(WT5",
      "SK-7",
      "M-2",
      "(N3",
      "connection.github.create",
    ]);
  });

  it("leaves plain words, CLI commands, file names, paths, addresses, class lists and SVG paths alone", () => {
    expect(
      [
        "Merging from Maia isn't available yet.",
        "maia session move <session-id> --to-node <name>",
        "The text of the repository's AGENTS.md and CLAUDE.md.",
        "Your own Skills, pinned in ~/.maia/intent/skills-lock.json.",
        "Enter an address like name@example.test.",
        "gap-0 p-0 [&>button.absolute]:hidden",
        "M4 1.1 7 6.9H1z",
        "session.history.read",
      ].map(internalCodeOf),
    ).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
