import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";

/** A class code: a short lowercase token and never host text. */
const classCodeSchema = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[a-z][a-z0-9_.-]*$/u),
);

/** `node.started`: the Node came up and reports how its previous run ended. */
export const nodeStartedEffectSchema = Schema.Struct({
  previousShutdown: Schema.Literals(["clean", "unclean"]),
});

/** A device or inode number as the host reports it: decimal digits alone. */
const fileNumber = Schema.String.check(
  Schema.isBetweenLength(1, 20),
  Schema.isPattern(/^[0-9]+$/u),
);

/**
 * `node.repository.readopted`: at its start, the Node found a registered
 * repository, or one of its Session worktrees, whose volume a reboot
 * renumbered (the same paths and inodes, one new device), and recorded the
 * new device. It names the inodes it verified; `previousState` is `moved`
 * when the renumbering alone made the worktree read as moved, and the Node
 * made it ready again.
 */
export const nodeRepositoryReadoptedEffectSchema = Schema.Struct({
  fromDevice: fileNumber,
  gitCommonInode: fileNumber,
  gitDirectoryInode: Schema.optional(fileNumber),
  previousState: Schema.optional(Schema.Literals(["moved"])),
  rootInode: fileNumber,
  subject: Schema.Literals(["repository", "worktree"]),
  subjectId: id,
  toDevice: fileNumber,
}).check(
  Schema.makeFilter(({ fromDevice, toDevice }) => fromDevice !== toDevice),
);

/** `node.stopping`: the Node begins a graceful stop. A crash writes nothing. */
export const nodeStoppingEffectSchema = Schema.Struct({
  reason: Schema.Literals(["stop"]),
});

const memoryLevel = Schema.Literals(["ok", "warn", "refuse"]);
const percent = Schema.Number.check(
  Schema.isBetween({ maximum: 100, minimum: 0 }),
);

/**
 * `node.memory.changed`: the host's available memory crossed a threshold, in
 * either direction. One event per level change; `thresholdPercent` is the
 * threshold between the two levels (the refuse one when either is `refuse`).
 */
export const nodeMemoryChangedEffectSchema = Schema.Struct({
  availablePercent: percent,
  level: memoryLevel,
  previousLevel: memoryLevel,
  thresholdPercent: percent,
});

/** `admission.refused`: an admission limit refuses a command. */
export const admissionRefusedEffectSchema = Schema.Struct({
  /** Refusals of the same scope that the one-per-minute limit merged into the previous row. */
  droppedSinceLast: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 }),
    ),
  ),
  reasonClass: classCodeSchema,
  resourceId: Schema.optional(id),
  scope: classCodeSchema,
  /** The Session the refusal names, when there is one. */
  sessionId: Schema.optional(id),
});
