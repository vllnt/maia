import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import type {
  ConnectionDetectResult,
  InstalledHarnessListResult,
  SkillsSyncShowResult,
} from "@maiaos/sdk";

import { executorNameOf } from "../../preview-shell/executor-icon";
import {
  type Badge,
  type ExecutorColumn,
  type InstructionStack,
  type Layer,
  type Level,
  LEVELS,
  type PinView,
  type SkillRow,
  type SkillStatus,
  type SyncMatrix,
} from "../../preview-shell/skills";

/** The most a resolved bundle may hold, in bytes: Codex's default `project_doc_max_bytes` (design §2). */
export const BUNDLE_CAP_BYTES = 32_768;

const utf8 = new TextEncoder();

/** A text's size as the Node counts it: UTF-8 bytes. */
export const bytesOf = (text: string): number => utf8.encode(text).byteLength;

const rank = (level: Level): number =>
  LEVELS.findIndex(({ id }) => id === level);

type LocalState = SkillsSyncShowResult["skills"][number]["state"];

/** The Node's word for one Skill on this machine, as the list's word. */
const LOCAL_STATUS: Readonly<Record<LocalState, SkillStatus>> = {
  added: "added",
  edited: "modified",
  ["in_sync"]: "current",
  missing: "missing",
};

/** Every status in words, with the colour the words carry; colour never stands alone. */
export const STATUS_BADGE: Readonly<Record<SkillStatus, Badge>> = {
  added: { text: "added here", tone: "needs-you" },
  current: { text: "current", tone: "done" },
  missing: { text: "missing", tone: "failed" },
  modified: { text: "modified", tone: "needs-you" },
  shadowed: { text: "shadowed", tone: "needs-you" },
};

/** One Skill a level holds: its name, its content digest and the state its source reports. */
export type LevelSkill = {
  readonly digest?: string;
  readonly level: Level;
  readonly name: string;
  readonly status: SkillStatus;
};

/**
 * The Skills a Session would see, one row per name. The most specific level
 * wins (Agent over Project over Workspace over You). A name that a broader
 * level also holds with a different digest is `shadowed`, naming the levels
 * it hides; the same content at two levels is one Skill, not a clash.
 */
export const resolveSkills = (
  skills: readonly LevelSkill[],
): readonly SkillRow[] => {
  const names = [...new Set(skills.map(({ name }) => name))].toSorted(
    (left, right) => left.localeCompare(right),
  );
  return names.flatMap((name): readonly SkillRow[] => {
    const named = skills.filter((skill) => skill.name === name);
    const [winner, ...rest] = named.toSorted(
      (left, right) => rank(right.level) - rank(left.level),
    );
    if (winner === undefined) return [];
    const shadows = rest
      .filter(({ digest }) => digest !== winner.digest)
      .map(({ level }) => level);
    return [
      {
        ...(winner.digest === undefined ? {} : { digest: winner.digest }),
        level: winner.level,
        name,
        shadows,
        status: shadows.length > 0 ? "shadowed" : winner.status,
      },
    ];
  });
};

/** The Workspace set's Skills as level entries: the digest on this Node, else the pinned one. */
export const workspaceSkillsOf = (
  show: SkillsSyncShowResult,
): readonly LevelSkill[] =>
  show.skills.map(({ localDigest, name, pinnedDigest, state }) => {
    const digest = localDigest ?? pinnedDigest;
    return {
      ...(digest === undefined ? {} : { digest }),
      level: "workspace",
      name,
      status: LOCAL_STATUS[state],
    };
  });

/**
 * The Node's pin for one Workspace key, mapped for the screen: its state,
 * its digests and commit, and each Skill resolved with the other levels'
 * Skills (`others`, none until a level beyond the Workspace has a read).
 */
export const pinViewOf = (
  show: SkillsSyncShowResult,
  others: readonly LevelSkill[] = [],
): PinView => {
  const rows = resolveSkills([...others, ...workspaceSkillsOf(show)]);
  if (show.pin === undefined || show.state === "unpinned")
    return { kind: "unpinned", rows };
  return {
    commit: show.pin.source.commit,
    digest: show.pin.digest,
    kind: "pinned",
    ...(show.pin.previousDigest === undefined
      ? {}
      : { previousDigest: show.pin.previousDigest }),
    rows,
    state: show.state,
    tampered: show.tampered,
  };
};

/** The pin's state in words: tampering first, since the Node refuses to build on that pin. */
export const pinBadgeOf = (pin: PinView): Badge => {
  if (pin.kind === "unpinned") return { text: "unpinned", tone: "muted" };
  if (pin.tampered) return { text: "tampered", tone: "failed" };
  return pin.state === "in_sync"
    ? { text: "in sync", tone: "done" }
    : { text: "drift", tone: "needs-you" };
};

/**
 * The sync matrix of one machine: its CLIs as columns, the set's Skills as
 * rows. The set column is the Node's answer; a CLI's own copy is not read
 * by any operation yet, so its cells say so.
 */
export const syncMatrixOf = (input: {
  readonly columns: readonly ExecutorColumn[];
  readonly machine: string;
  readonly rows: readonly SkillRow[];
}): SyncMatrix => ({
  columns: input.columns,
  machine: input.machine,
  rows: input.rows.map(({ name, status }) => ({
    cells: input.columns.map(() => ({ kind: "unknown" as const })),
    name,
    set: STATUS_BADGE[status],
  })),
});

/** The installed-list id of the Codex CLI, which `connection.detect` names `codex-cli`. */
const CODEX_HARNESS = "codex";

/** The part of `connection.detect` the columns read. */
export type DetectedCLIs = {
  readonly executors: readonly {
    readonly binary: { readonly found: boolean };
    readonly executor: ConnectionDetectResult["executors"][number]["executor"];
  }[];
};

/** The part of `harness.installed.list` the columns read. */
export type InstalledCLIs = {
  readonly items: readonly {
    readonly displayName: string;
    readonly harnessId: string;
    readonly status: InstalledHarnessListResult["items"][number]["status"];
  }[];
};

/**
 * The CLIs found on this machine, one column each: the vendor executors
 * `connection.detect` found, then the other harnesses `harness.installed.list`
 * detected. Either read may be missing; the columns then hold what the other
 * gave.
 */
export const executorColumnsOf = (
  detected?: DetectedCLIs,
  installed?: InstalledCLIs,
): readonly ExecutorColumn[] => {
  const vendor = (detected?.executors ?? [])
    .filter(({ binary }) => binary.found)
    .map(({ executor }) => ({ id: executor, label: executorNameOf(executor) }));
  const seen = new Set<string>(vendor.map(({ id }) => id));
  const others = (installed?.items ?? [])
    .filter(({ status }) => status === "detected")
    .map(({ displayName, harnessId }) =>
      harnessId === CODEX_HARNESS
        ? { id: EXECUTOR_IDS.codex, label: executorNameOf(EXECUTOR_IDS.codex) }
        : { id: harnessId, label: displayName },
    )
    .filter(({ id }) => !seen.has(id));
  return [...vendor, ...others];
};

/** A level's instructions from a text the Node holds; empty text is an empty level. */
export const textLayer = (
  level: Level,
  record: {
    readonly digest: string;
    readonly revision: string;
    readonly text: string;
  },
): Layer =>
  record.text.trim() === ""
    ? { level, state: { kind: "empty" } }
    : {
        level,
        state: {
          bytes: bytesOf(record.text),
          digest: record.digest,
          kind: "text",
          revision: record.revision,
          text: record.text,
        },
      };

/**
 * The instructions a Session receives, in the order it receives them:
 * You, then the Workspace, the Project and the Agent, each later level
 * winning a conflict. The total counts the levels the Node gave text for;
 * a level it cannot read stays in the order with its ask.
 */
export const instructionStackOf = (
  layers: readonly Layer[],
): InstructionStack => {
  const ordered = layers.toSorted(
    (left, right) => rank(left.level) - rank(right.level),
  );
  const sized = ordered.map((layer) => ({
    bytes: layer.state.kind === "text" ? layer.state.bytes : 0,
    level: layer.level,
  }));
  const totalBytes = sized.reduce((sum, { bytes }) => sum + bytes, 0);
  const over = totalBytes > BUNDLE_CAP_BYTES;
  const largest = sized.toSorted((left, right) => right.bytes - left.bytes)[0];
  return {
    capBytes: BUNDLE_CAP_BYTES,
    layers: ordered,
    ...(over && largest !== undefined ? { largest: largest.level } : {}),
    over,
    totalBytes,
  };
};

const SET_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** Whether a text is a Workspace key `skills.sync.*` takes: a lowercase slug of at most 63 characters. */
export const isSetKey = (key: string): boolean => SET_KEY.test(key);

/**
 * A first guess at the Workspace's set key from its name. The Node keys a
 * set by a free slug, not by the Workspace's id (SK-9), so the person may
 * change it.
 */
export const setKeyOf = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 63)
    .replace(/-+$/u, "");
