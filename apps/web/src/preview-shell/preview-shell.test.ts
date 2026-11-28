import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const APP = resolve(import.meta.dirname, "../..");

/** The app's own sources: tests and `testing/` fixtures may show anything. */
const appSourcesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : appSourcesIn(path);
    return /\.tsx?$/u.test(entry.name) &&
      !/\.(?:test|d)\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

/**
 * Text that shows a success the Node did not return, each with the fix. The
 * views (`src/preview-shell`) cannot reach the Node, so a store there that
 * replays the person's edits over the Node's list fakes a change.
 */
const FAKE_SUCCESS: readonly {
  readonly fix: string;
  readonly pattern: RegExp;
  readonly scope: string;
}[] = [
  {
    fix: 'a "(sample)" mark presents made-up data as an answer. Show the Node\'s answer, or the CLI line (`CliOnly`) when the browser cannot call the operation.',
    pattern: /\(sample\)/u,
    scope: "src",
  },
  {
    fix: "a receipt id made in the browser. Quote `receipt.receiptId` from the Node's confirmation (`useFlow`'s `receipt`).",
    pattern: /\brcpt-/u,
    scope: "src",
  },
  {
    fix: "a view store that replays or fakes a change over the Node's data. Send the change through the slot the live shell fills (`changeSlot`), keep the Node's answer, and read the Node again.",
    pattern: /\breplay|\bfakes?\b/iu,
    scope: "src/preview-shell",
  },
  {
    fix: 'a "Preview only" control pretends to act. Run the operation through the Node (`useFlow`, `changeSlot`) with its preview, confirmation and receipt, or show it read-only with the CLI line (`CliOnly`).',
    pattern: /\bpreview only\b/iu,
    scope: "src",
  },
  {
    fix: "a transcript line the browser writes as the assistant's or the Node's. Show the Node's transcript, and run a command through `onCommand` or open the page that does it.",
    pattern: /kind: "(?:assistant|receipt)",\s*text:/u,
    scope: "src/preview-shell",
  },
  {
    fix: "a board that keeps a change in the browser when the Node's source declines it. Send every change to the source: it runs on the Node, or the Node's reason and the CLI line show (`NOT_ON_NODE`).",
    pattern:
      /if \(!source\.\w+\(|leaves it to the local board|local board takes/u,
    scope: "src",
  },
];

/** Each line of one file that shows a success the Node did not return, with its fix. */
const fakesIn = (file: string, text: string): readonly string[] =>
  FAKE_SUCCESS.filter(({ scope }) => file.startsWith(`${scope}/`)).flatMap(
    ({ fix, pattern }) =>
      text
        .split("\n")
        .flatMap((line, index) =>
          pattern.test(line) ? [`${file}:${String(index + 1)}: ${fix}`] : [],
        ),
  );

describe("success the Node did not return", () => {
  const sources = appSourcesIn(resolve(APP, "src"));

  it("finds the app's sources", () => {
    expect(sources.length).toBeGreaterThan(200);
  });

  it("is never shown: no sample receipt, no browser-made receipt id, no store that replays edits, no preview-only control, no browser-written reply", () => {
    expect(
      sources.flatMap((file) =>
        fakesIn(file.slice(APP.length + 1), readFileSync(file, "utf8")),
      ),
    ).toEqual([]);
  });

  it("catches the fakes it replaced", () => {
    expect(
      [
        ["src/preview-shell/inbox/detail.tsx", "`rcpt-${id} (sample)`"],
        [
          "src/preview-shell/agents/store.tsx",
          " * panel. The edits replay over every new read of the Node, so the list never",
        ],
        [
          "src/preview-shell/project-settings/model.ts",
          " * no protocol operation yet: the preview fakes it.",
        ],
        [
          "src/preview-shell/conversation/connect.tsx",
          '  { kind: "assistant", text: previewReplyOf(name, arguments_) },',
        ],
        [
          "src/preview-shell/conversation/commands/commands.ts",
          "  `Preview only. This would ${VERBS[name]}.`;",
        ],
        [
          "src/preview-shell/settings/passkeys/passkeys.tsx",
          "            `Preview only: nothing was sent.`,",
        ],
        [
          "src/preview-shell/goals/store.tsx",
          "      if (!source.change(workspaceId, next)) local.change(next);",
        ],
        [
          "src/preview-shell/goals/store.tsx",
          "  /** Runs a change on the Node; `false` leaves it to the local board (a goal the Node does not hold). */",
        ],
      ].map(([file = "", text = ""]) => fakesIn(file, text).length),
    ).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);
    expect(
      fakesIn("src/new-session/commands.ts", "a retry replays the receipt"),
    ).toEqual([]);
  });
});
