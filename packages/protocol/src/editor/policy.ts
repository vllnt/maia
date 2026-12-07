import {
  hasControlCharacter,
  PROTOCOL_IDENTIFIER_PATTERN,
} from "../envelope/index.js";

/** Receipts of `editor.open` target this type, keyed by the Session or Project it opened. */
export const EDITOR_AGGREGATE_TYPE = "editor";

/** The most editors `editor.list` names. */
export const MAX_EDITORS = 32;

/** The longest editor name a list shows. */
export const MAX_EDITOR_LABEL_LENGTH = 128;

/** The longest path inside a worktree that `editor.open` takes. */
export const MAX_EDITOR_PATH_LENGTH = 1024;

/** The highest line `editor.open` takes. */
export const MAX_EDITOR_LINE = 10_000_000;

/**
 * Where an editor on the list comes from: `detected` on the Node's machine
 * (an application that says it opens source code), or `configured` in the
 * `[node]` table of `config.toml`.
 */
export const EDITOR_SOURCES = ["detected", "configured"] as const;
export type EditorSource = (typeof EDITOR_SOURCES)[number];

/** What `editor.open` opened: a Session's worktree or a Project's folder. */
export const EDITOR_TARGET_KINDS = ["session", "project"] as const;
export type EditorTargetKind = (typeof EDITOR_TARGET_KINDS)[number];

/** An editor's id: a protocol identifier, such as an application's bundle id. */
export const isEditorId = (value: string): boolean =>
  value.length <= 128 && PROTOCOL_IDENTIFIER_PATTERN.test(value);

const BACKSLASH = String.fromCodePoint(92);

/**
 * A path inside a worktree or a Project's folder: relative, `/` between its
 * parts, no part empty, `.` or `..`, and no backslash or control character.
 * `src/app.ts` passes; `/etc/hosts`, `../x` and `a//b` do not.
 */
export const isEditorPath = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_EDITOR_PATH_LENGTH &&
  !value.includes(BACKSLASH) &&
  !hasControlCharacter(value) &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
