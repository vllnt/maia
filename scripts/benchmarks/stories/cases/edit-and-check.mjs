import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, keyIn } from "../verifier-cases.mjs";

/**
 * The edit-and-check verifier's cases: the run's record and the Node's
 * answers to `maia session show`, `session diff` and `session history
 * read`, recorded on the published 0.1.0-canary.463 with the stand-in that
 * carries out an `Edit:` plan. The first failure is a stand-in that skips
 * the edit, the mistake the story exists to catch.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Result} Result
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ role: string; text: string; toolName?: string; toolOutcome?: string; turnId: string }} Message
 * @typedef {{ check?: unknown; content: string; path: string; session?: unknown; turn: string }} Run
 */

const stories = join(dirname(fileURLToPath(import.meta.url)), "..");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(stories, "../../fixtures/bench-stories/edit-and-check.json"),
    "utf8",
  ),
);

/** The replies the edit-and-check verifier passes on. */
export const world = recorded.world;

/** The record the edit-and-check verifier passes on. */
export const record = recorded.record;

const SHOW = keyIn(world, "session show ", 0);
const DIFF = keyIn(world, "session diff ", 0);
const HISTORY = keyIn(world, "session history read ", 0);

/** The recorded diff with `change` applied. @param {(diff: Result) => void} change */
const diffWith = (change) => changedIn(world, DIFF, change);

/** The recorded history with its messages passed through `change`. @param {(messages: Message[]) => Message[]} change */
const historyWith = (change) =>
  changedIn(world, HISTORY, (result) => {
    result.messages = change(/** @type {Message[]} */ (result.messages));
  });

/** The messages with the one that passes `which` changed by `change`. @param {(message: Message) => boolean} which @param {(message: Message) => void} change */
const messageWith = (which, change) =>
  historyWith((messages) =>
    messages.map((message) => {
      if (which(message)) change(message);
      return message;
    }),
  );

const isFileChange = (/** @type {Message} */ { toolName }) =>
  toolName === "file_change";
const isCheck = (/** @type {Message} */ { toolName }) => toolName === "command";
const isAnswer = (/** @type {Message} */ { role }) => role === "assistant";

/** The record with the field `key` left out. @param {keyof Run} key */
const recordWithout = (key) => ({
  ...copied(recorded.record),
  [key]: undefined,
});

/** The recorded `session show` with its Session changed by `change`. @param {(session: Result) => void} change */
const shownWith = (change) =>
  changedIn(world, SHOW, (result) => {
    change(/** @type {Result} */ (result.session));
  });

/** Another Session's ID, as the Node writes them. */
const OTHER = "session_00000000000000000000000000000000";

/** A second file's section, which adds the story's line. */
const LATER_FILE = [
  "diff --git a/zzz-other.txt b/zzz-other.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/zzz-other.txt",
  "@@ -0,0 +1 @@",
  "+edited by the stand-in",
  "",
].join("\n");

/** A second run of the check, failed, before the answer. @param {Message[]} messages */
const checkedAgainAndFailed = (messages) => {
  const check = /** @type {Message} */ (messages.find(isCheck));
  const again = { ...check, toolOutcome: "failed" };
  return [...messages.slice(0, -1), again, ...messages.slice(-1)];
};

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    /the Session's diff holds no stand-in-edit\.txt; it changed \[\]/u,
    diffWith((diff) => {
      diff.files = [];
      diff.patch = "";
      diff.totalFiles = 0;
    }),
  ],
  [
    /the Session's diff has stand-in-edit\.txt "deleted", not added/u,
    diffWith((diff) => {
      diff.files = /** @type {Array<Result>} */ (diff.files).map((file) => ({
        ...file,
        status: "deleted",
      }));
    }),
  ],
  [
    /the Session's patch of stand-in-edit\.txt lacks \["edited by the stand-in"\]/u,
    diffWith((diff) => {
      diff.patch = String(diff.patch).replace("+edited", "+written");
    }),
  ],
  [
    /the Session's patch has no change to stand-in-edit\.txt/u,
    diffWith((diff) => {
      diff.patch = "";
    }),
  ],
  [
    /the Session's turn holds no file change/u,
    historyWith((messages) => messages.filter((each) => !isFileChange(each))),
  ],
  [
    /the Session's file change "failed", not succeeded/u,
    messageWith(isFileChange, (message) => {
      message.toolOutcome = "failed";
    }),
  ],
  [
    /the Session's turn holds no "test -s stand-in-edit\.txt"/u,
    historyWith((messages) => messages.filter((each) => !isCheck(each))),
  ],
  [
    /the Session's "test -s stand-in-edit\.txt" "failed", not succeeded/u,
    messageWith(isCheck, (message) => {
      message.toolOutcome = "failed";
    }),
  ],
  [
    /the Session ran "test -s stand-in-edit\.txt" before its file change/u,
    historyWith((messages) => [
      ...messages.filter((each) => !isFileChange(each) && !isCheck(each)),
      ...messages.filter(isCheck),
      ...messages.filter(isFileChange),
    ]),
  ],
  [
    /the Session's turn does not end with "Edited stand-in-edit\.txt; test -s stand-in-edit\.txt exited 0"/u,
    messageWith(isAnswer, (message) => {
      message.text = message.text.replace("exited 0", "exited 1");
    }),
  ],
  [
    /the Session's turn holds no file change/u,
    messageWith(isFileChange, (message) => {
      message.turnId = "turn_earlier";
    }),
  ],
  [
    /the Session's turn is "running", not completed/u,
    changedIn(world, SHOW, (result) => {
      /** @type {{ latestTurnState: string }} */ (
        result.session
      ).latestTurnState = "running";
    }),
  ],
  [
    /the Session's newest turn is "turn_later", not the recorded/u,
    shownWith((session) => {
      session.latestTurnId = "turn_later";
    }),
  ],
  [
    /maia session show answered for "session_0{32}", not session_/u,
    shownWith((session) => {
      session.id = OTHER;
    }),
  ],
  [
    /maia session diff answered for "session_0{32}", not session_/u,
    diffWith((diff) => {
      diff.sessionId = OTHER;
    }),
  ],
  [
    /the Session's diff is of branch "maia\/workspace_other", not its worktree's/u,
    diffWith((diff) => {
      diff.branch = "maia/workspace_other";
    }),
  ],
  [
    /the Session's diff is of baseRevision "0{40}", not its worktree's/u,
    diffWith((diff) => {
      diff.baseRevision = "0".repeat(40);
    }),
  ],
  [
    /the Session's patch of stand-in-edit\.txt lacks \["edited by the stand-in"\]/u,
    diffWith((diff) => {
      diff.files = [
        .../** @type {Array<Result>} */ (diff.files),
        { deletions: 0, insertions: 1, path: "zzz-other.txt", status: "added" },
      ];
      diff.patch =
        String(diff.patch).replace("+edited by", "+wrong content, not") +
        LATER_FILE;
    }),
  ],
  [
    /the Session's "test -s stand-in-edit\.txt" "failed", not succeeded/u,
    historyWith(checkedAgainAndFailed),
  ],
  [
    /the Session's turn does not end with "Edited stand-in-edit\.txt; test -s stand-in-edit\.txt exited 0"/u,
    historyWith((messages) => [
      ...messages,
      { .../** @type {Message} */ (messages.find(isCheck)) },
    ]),
  ],
  [/the runner recorded no Session/u, world, recordWithout("session")],
  [/the runner recorded no turn/u, world, recordWithout("turn")],
  [
    /the runner recorded no turn/u,
    world,
    { ...copied(recorded.record), turn: "" },
  ],
  [/the runner recorded no file to write/u, world, recordWithout("path")],
  [/the runner recorded no content/u, world, recordWithout("content")],
  [/the runner recorded no check/u, world, recordWithout("check")],
];
