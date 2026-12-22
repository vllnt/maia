import { Effect } from "effect";
import * as Schema from "effect/Schema";

import { normalizePanelOrigin, PANEL_ORIGIN_PATTERN } from "./panel-origin.js";

/**
 * The `[node]` table of `config.toml`: the Node's policy and limits, each key
 * with its type, range and default. `schema.ts` places it under `node`.
 */

const SESSION_CAP_MAXIMUM = 64;

const sessionCap = (fallback: number, description: string) =>
  Schema.Int.check(
    Schema.isBetween({ maximum: SESSION_CAP_MAXIMUM, minimum: 1 }),
  ).pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

const percent = (fallback: number, description: string) =>
  Schema.Finite.check(Schema.isBetween({ maximum: 100, minimum: 0 })).pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

const flag = (fallback: boolean, description: string) =>
  Schema.Boolean.pipe(
    Schema.annotate({ default: fallback, description }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(fallback)),
  );

/** The ports a Session may lease: from 1024, to 65535, and at most 4096 of them. */
const PORT_RANGE_PATTERN = /^[0-9]{4,5}-[0-9]{4,5}$/u;
const MIN_LEASE_PORT = 1024;
const MAX_LEASE_PORT = 65_535;
const MAX_LEASE_PORTS = 4096;
const DEFAULT_PORT_RANGE = "41000-41999";

/**
 * The decoder checks the bounds. The published JSON Schema carries the pattern
 * and the length, not the bounds. The bounds check comes first, because a
 * filter with no JSON Schema form, placed last, would drop the key's text and
 * default.
 */
const portRange = Schema.String.check(
  Schema.makeFilter((value: string) => {
    if (!PORT_RANGE_PATTERN.test(value)) return true;
    const [start = 0, end = 0] = value.split("-").map(Number);
    return start >= MIN_LEASE_PORT &&
      end <= MAX_LEASE_PORT &&
      start <= end &&
      end - start < MAX_LEASE_PORTS
      ? true
      : `Expected a range of at most ${String(MAX_LEASE_PORTS)} ports from ${String(MIN_LEASE_PORT)} to ${String(MAX_LEASE_PORT)}`;
  }),
  Schema.isPattern(PORT_RANGE_PATTERN),
  Schema.isBetweenLength(9, 11),
).pipe(
  Schema.annotate({
    default: DEFAULT_PORT_RANGE,
    description:
      "The ports the Node leases to Sessions, as `<start>-<end>`: from 1024 to 65535, at most 4096 ports.",
  }),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(DEFAULT_PORT_RANGE)),
);

/**
 * The most bytes of all the files of one turn together, and the media types a
 * turn may carry: the protocol's `MAX_TURN_ATTACHMENT_BYTES` and
 * `TURN_ATTACHMENT_MEDIA_TYPES`, which a Node test keeps equal to these.
 */
const TURN_ATTACHMENT_MAXIMUM_BYTES = 524_288;
const DEFAULT_TURN_ATTACHMENT_TYPES =
  "image/gif,image/jpeg,image/png,image/svg+xml,image/webp,text/html";
const TURN_ATTACHMENT_TYPE = String.raw`(?:image\/(?:gif|jpeg|png|svg\+xml|webp)|text\/html)`;
/** A comma list, as the TOML reader has no list: at least one listed type, each one a known type. */
const TURN_ATTACHMENT_TYPES_PATTERN = new RegExp(
  `^ *${TURN_ATTACHMENT_TYPE}(?: *, *${TURN_ATTACHMENT_TYPE})* *$`,
  "u",
);

const turnAttachmentTypes = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(TURN_ATTACHMENT_TYPES_PATTERN),
).pipe(
  Schema.annotate({
    default: DEFAULT_TURN_ATTACHMENT_TYPES,
    description:
      "The media types a turn may carry as attachments, as a comma list of `image/gif`, `image/jpeg`, `image/png`, `image/svg+xml`, `image/webp` and `text/html`.",
  }),
  Schema.withDecodingDefaultTypeKey(
    Effect.succeed(DEFAULT_TURN_ATTACHMENT_TYPES),
  ),
);

/** `https://` (8), a DNS name (at most 253), `:65535` (6) and a closing `/` (1). */
const MAX_PANEL_ORIGIN_LENGTH = 268;

/**
 * The decoder asks for what a pattern cannot say: a host and port that the URL
 * parser accepts. The filter comes first, so the key keeps its text in the
 * published JSON Schema, which carries the pattern and the length. The
 * shortest origin, `https://x`, is 9 characters. The published schema says
 * `minLength: 5` for it, because the generator counts code points and halves
 * a UTF-16 length bound (`port_range` shows the same); the pattern still needs
 * the host's first character, so both refuse `https://`.
 */
const panelOrigin = Schema.String.check(
  Schema.makeFilter((value: string) =>
    normalizePanelOrigin(value) === undefined
      ? "Expected one https origin, as `https://host` or `https://host:port`, with no user, path, query or fragment"
      : true,
  ),
  Schema.isPattern(PANEL_ORIGIN_PATTERN),
  Schema.isBetweenLength(9, MAX_PANEL_ORIGIN_LENGTH),
).pipe(
  Schema.annotate({
    description:
      "The one extra origin the local web panel admits, for a browser on another machine of your private network behind an HTTPS reverse proxy, as `https://host` or `https://host:port`. The Node matches the request's Host and Origin to it exactly. Unset: the panel admits its own loopback address alone.",
  }),
);

/** A command on the Node's PATH (`my-editor`) or an absolute path to one. */
const EDITOR_COMMAND_PATTERN = /^(?:\/\P{Cc}+|[A-Za-z0-9._+-]+)$/u;
/** Words split on spaces, with `{path}` in one of them; no shell reads them. */
const EDITOR_ARGUMENTS_PATTERN = /^\P{Cc}*\{path\}\P{Cc}*$/u;

const editorCommand = Schema.String.check(
  Schema.isBetweenLength(1, 4096),
  Schema.isPattern(EDITOR_COMMAND_PATTERN),
).pipe(
  Schema.annotate({
    description:
      "Your editor's command, a name on the Node's PATH or an absolute path. `editor.open` lists it first and uses it when no editor is named.",
  }),
);

const editorArguments = Schema.String.check(
  Schema.isBetweenLength(6, 1024),
  Schema.isPattern(EDITOR_ARGUMENTS_PATTERN),
).pipe(
  Schema.annotate({
    description:
      "The words `editor_command` takes, split on spaces with no shell: `{path}` becomes the folder or file and `{line}` the line, as in `--goto {path}:{line}`. Unset: `{path}`.",
  }),
);

const AUTO_RESUME_LIMIT_MAXIMUM = 100;
/** 1 TiB: a size floor above it would never be the lower of the two on a disk a Node keeps its state on. */
const MIN_DISK_FREE_GIB_MAXIMUM = 1024;

const nodeFields = {
  autoResumeLimit: Schema.Int.check(
    Schema.isBetween({ maximum: AUTO_RESUME_LIMIT_MAXIMUM, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 3,
      description:
        "How many times the Node resumes one Session that a hard stop cut, in a rolling hour, from 0 to 100. 0 turns automatic resumes off.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(3)),
  ),
  compileCache: flag(
    true,
    "Whether the Node keeps a compile cache in its state folder to start faster. Read before the Node loads, so a change takes effect at the next start.",
  ),
  defaultAccountSessions: sessionCap(
    2,
    "How many Sessions one account may run at once by default, from 1 to 64.",
  ),
  editorArguments: Schema.optionalKey(editorArguments),
  editorCommand: Schema.optionalKey(editorCommand),
  eventRetention: Schema.Literals(["keep", "prune"]).pipe(
    Schema.annotate({
      default: "keep",
      description:
        "`prune` deletes journal events older than 14 days, or the oldest first while the journal passes 64 MiB, and the deletion cannot be undone; `keep` deletes none.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("keep" as const)),
  ),
  headlessApprovals: Schema.Literals(["on", "off"]).pipe(
    Schema.annotate({
      default: "on",
      description:
        "`off` turns every approval grant of a coordinator off for this Node (D-199); `on` lets a Project's grant admit its coordinator's answers.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("on" as const)),
  ),
  headroomEnabled: flag(
    true,
    "Whether the Node refuses new work when the host's load, disk or memory is short of the five limits below.",
  ),
  hostAuthority: Schema.Literals(["disabled", "enabled"]).pipe(
    Schema.annotate({
      default: "disabled",
      description:
        "`enabled` allows Sessions that run outside the sandbox with the owner's authority (D-198); `disabled` refuses them.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed("disabled" as const)),
  ),
  maxActiveSessions: sessionCap(
    8,
    "How many Sessions the Node runs at once, from 1 to 64.",
  ),
  maxLoadPerCpu: Schema.Finite.check(
    Schema.isBetween({ maximum: 1000, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 1,
      description:
        "The Node refuses new work above this host load per CPU, from 0 to 1000.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(1)),
  ),
  minDiskFreeGib: Schema.Int.check(
    Schema.isBetween({ maximum: MIN_DISK_FREE_GIB_MAXIMUM, minimum: 0 }),
  ).pipe(
    Schema.annotate({
      default: 10,
      description:
        "The Node refuses new work below this many GiB of free disk, from 0 to 1024, when that is the lower of the two floors. 0 turns it off.",
    }),
    Schema.withDecodingDefaultTypeKey(Effect.succeed(10)),
  ),
  minDiskFreePercent: percent(
    10,
    "The Node refuses new work below this percentage of free disk, from 0 to 100, when that is the lower of the two floors.",
  ),
  minMemoryAvailablePercent: percent(
    10,
    "The Node refuses new work below this percentage of available memory, from 0 to 100.",
  ),
  panelOrigin: Schema.optionalKey(panelOrigin),
  portRange,
  secretStore: Schema.optionalKey(
    Schema.Literals(["local", "managed"]).pipe(
      Schema.annotate({
        description:
          "`managed` asks for the platform's secret store (Keychain on macOS, systemd-creds on Linux) for a profile with no Connection; `local` keeps owner-private files. Unset: the profile keeps its own choice.",
      }),
    ),
  ),
  turnAttachmentMaxBytes: Schema.Int.check(
    Schema.isBetween({
      maximum: TURN_ATTACHMENT_MAXIMUM_BYTES,
      minimum: 1,
    }),
  ).pipe(
    Schema.annotate({
      default: TURN_ATTACHMENT_MAXIMUM_BYTES,
      description:
        "The most bytes of all the files of one turn together, from 1 to 524288.",
    }),
    Schema.withDecodingDefaultTypeKey(
      Effect.succeed(TURN_ATTACHMENT_MAXIMUM_BYTES),
    ),
  ),
  turnAttachmentTypes,
  warnMemoryAvailablePercent: percent(
    20,
    "The Node reports a warning, and keeps admitting, below this percentage of available memory, from 0 to 100.",
  ),
};

export const nodeTable = Schema.Struct(nodeFields);
