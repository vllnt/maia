import type { LocalNodeCallResult } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  formatRows,
  type OutputContext,
  tab,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import { type CliNodeCall, commandIdentifier } from "../local-node/index.js";

/** What the `editor` leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type EditorContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

type EditorList = LocalNodeCallResult<"editor.list">;
type EditorOpen = LocalNodeCallResult<"editor.open">;

const callOf = (context: EditorContext): CliNodeCall => {
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Opening an editor is unavailable.");
  return call;
};

const listText = ({ defaultEditorId, editors }: EditorList): string =>
  formatRows(
    editors,
    ({ available, id, label, source }) =>
      tab([
        id === defaultEditorId ? `${id} (default)` : id,
        label,
        source,
        available ? "yes" : "no",
      ]),
    {
      empty:
        "No editor on this machine. Set editor_command in config.toml to name one.",
      headers: ["ID", "LABEL", "SOURCE", "AVAILABLE"],
    },
  );

/** `maia editor list`: the editors this machine's Node can open, the default marked. */
export const runEditorList = (
  tokens: readonly string[],
  context: EditorContext,
): CommandEffect =>
  Effect.suspend(() => {
    requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
    return Effect.map(callOf(context)("editor.list", {}), (result) =>
      writeNodeResult(result, context, {
        toResult: (value) => ({ command: value.method, result: value }),
        toText: ({ result: value }) => listText(value),
      }),
    );
  });

/** `src/app.ts:12` names a line; a path with no numeric suffix names the file alone. */
const fileOf = (argument: string | undefined) => {
  if (argument === undefined) return {};
  const match = /^(.+):([1-9]\d*)$/u.exec(argument);
  return match?.[1] === undefined || match[2] === undefined
    ? { path: argument }
    : { line: Number(match[2]), path: match[1] };
};

/** The Session or the Project whose folder opens: one of the two. */
const targetOf = (options: ReadonlyMap<string, string>) => {
  const sessionId = options.get("--session");
  const projectId = options.get("--project");
  if ((sessionId === undefined) === (projectId === undefined))
    throw new CliArgumentError(
      "Name the folder to open with one of '--session <id>' and '--project <id>'.",
    );
  return sessionId === undefined ? { projectId } : { sessionId };
};

const OPEN_OPTIONS = new Set([
  "--command-id",
  "--editor",
  "--project",
  "--session",
]);

const openText = ({ editor, path, target }: EditorOpen): string =>
  `${tab([editor.label, target.kind, target.id, path ?? "."])}\n`;

/**
 * `maia editor open [<path>[:<line>]] (--session <id> | --project <id>)
 * [--editor <id>]`: opens the Session's worktree or the Project's folder,
 * or one file in it, in an editor on this machine.
 */
export const runEditorOpen = (
  tokens: readonly string[],
  context: EditorContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { options, positionals } = parseOptions(tokens, OPEN_OPTIONS);
    const [file, ...rest] = positionals;
    requirePositionals(rest, 0);
    const editorId = options.get("--editor");
    const parameters = {
      commandId: yield* commandIdentifier(options.get("--command-id")),
      ...(editorId === undefined ? {} : { editorId }),
      ...fileOf(file),
      ...targetOf(options),
    };
    const result = yield* callOf(context)("editor.open", parameters);
    return writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: ({ result: value }) => openText(value),
    });
  });
