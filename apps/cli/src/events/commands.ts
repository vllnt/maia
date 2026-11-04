import {
  findEventKind,
  type LocalNodeCallParameters,
  type LocalNodeCallResult,
  localNodeRequestPayloadSchema,
  SESSION_ACTIVITY_SUBJECT_TYPE,
  SESSION_STATUS_SUBJECT_TYPE,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptionsWith,
  readPageSize,
  requirePositionals,
} from "../command-line/input/index.js";
import type { CliNodeCall } from "../local-node/index.js";

/** What `events read` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type EventsContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Parameters = LocalNodeCallParameters<"events.read">;
type Result = LocalNodeCallResult<"events.read">;

const MAX_LIMIT = 100;

const readSubject = (value: string): NonNullable<Parameters["subject"]> => {
  const split = value.indexOf(":");
  if (split < 1 || split === value.length - 1)
    throw new CliArgumentError("Option '--subject' must be <type>:<id>.");
  const type = value.slice(0, split);
  if (
    type !== SESSION_ACTIVITY_SUBJECT_TYPE &&
    type !== SESSION_STATUS_SUBJECT_TYPE
  )
    throw new CliArgumentError(
      `Option '--subject' type must be ${SESSION_ACTIVITY_SUBJECT_TYPE} or ${SESSION_STATUS_SUBJECT_TYPE}.`,
    );
  return { id: value.slice(split + 1), type };
};

const readKinds = (value: string): string[] => {
  const kinds = value.split(",");
  const unknown = kinds.find((kind) => findEventKind(kind) === undefined);
  if (unknown !== undefined)
    throw new CliArgumentError(`Unknown event kind '${unknown}'.`);
  return kinds;
};

/** The flags are the operation's parameters, one for one. */
const readParameters = (tokens: readonly string[]): Parameters => {
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set(["--kind", "--limit", "--since", "--subject"]),
    allowedFlags: new Set(),
    repeatable: new Set(["--kind"]),
  });
  requirePositionals(parsed.positionals, 0);
  const kind = parsed.options.get("--kind");
  const limit = parsed.options.get("--limit");
  const since = parsed.options.get("--since");
  const subject = parsed.options.get("--subject");
  const parameters: Parameters = {
    ...(kind === undefined ? {} : { kinds: readKinds(kind) }),
    ...(limit === undefined ? {} : { limit: readPageSize(limit, MAX_LIMIT) }),
    ...(since === undefined ? {} : { since }),
    ...(subject === undefined ? {} : { subject: readSubject(subject) }),
  };
  if (
    !localNodeRequestPayloadSchema.safeParse({
      method: "events.read",
      parameters,
    }).success
  )
    throw new CliArgumentError(
      "Options '--kind', '--since' and '--subject' must be valid event filters.",
    );
  return parameters;
};

const formatResult = (value: Result): string => {
  if (value.status === "invalid_cursor")
    return "invalid cursor; read again without --since\n";
  if (value.status === "cursor_reset_required")
    return `cursor reset (${value.reason}); resume with --since ${value.next}\n`;
  const lines = value.events.map(
    (event) =>
      `${event.seq}\t${event.kind}\t${cell(event.subject.id)}\t${event.ts}\n`,
  );
  return `${lines.join("")}next ${value.next}\n`;
};

/**
 * `maia events read [--kind <kind>]... [--since <cursor>] [--subject <type>:<id>]
 * [--limit <1..100>]`: one page of the Node's public events. The JSON result nests
 * the `events.read` response unchanged under `result`, and every response
 * status, an empty page included, exits 0: scripts read `status`.
 */
export const runEventsRead = (
  tokens: readonly string[],
  context: EventsContext,
) => {
  const parameters = readParameters(tokens);
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.map(call("events.read", parameters), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: "events.read", result: value }),
      toText: ({ result: value }) => formatResult(value),
    }),
  );
};
