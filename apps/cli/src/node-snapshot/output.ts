import type {
  NodeSnapshotCreateResult,
  NodeSnapshotRestoreConfirmResult,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/sdk";

import { fields, formatRows, tab } from "../command-line/emit/index.js";

export type NodeSnapshotResult =
  | NodeSnapshotCreateResult
  | NodeSnapshotRestoreConfirmResult
  | NodeSnapshotRestorePreviewResult;

/** JSON output is the lossless SDK result; text names the file, its digest and what a restore would change. */
export type CliNodeSnapshotResult = {
  readonly command: NodeSnapshotResult["method"];
  readonly result: NodeSnapshotResult;
};

type Counts = Readonly<Record<string, number>>;

const total = (counts: Counts): number =>
  Object.values(counts).reduce((sum, rows) => sum + rows, 0);

const CHANGES_TABLE = {
  empty: "Every table holds as many rows on this Node as in the snapshot.",
  headers: ["TABLE", "NOW", "SNAPSHOT"],
} as const;

/** The tables whose row count a restore would change, by name. */
const changes = (current: Counts, snapshot: Counts) =>
  [...new Set([...Object.keys(current), ...Object.keys(snapshot)])]
    .toSorted()
    .flatMap((table) => {
      const now = current[table] ?? 0;
      const restored = snapshot[table] ?? 0;
      return now === restored ? [] : [{ now, restored, table }];
    });

const createText = (result: NodeSnapshotCreateResult): string =>
  fields([
    ["Snapshot", result.path],
    ["Digest", result.manifest.payload.digest],
    ["Bytes", String(result.bytes)],
    ["Schema", String(result.manifest.schemaVersion)],
    ["Node", result.manifest.nodeVersion],
    ["Created", result.manifest.createdAt],
    ["Rows", String(total(result.manifest.counts))],
    ["Excluded", result.manifest.excluded.join(", ")],
  ]);

type SecretReference =
  NodeSnapshotRestoreConfirmResult["secretsToReEnter"][number];

/**
 * The commands that replace each kind of secret on another profile, the
 * secret's ID filled in: a name in use stays taken, so each replacement takes
 * a new name, and so a new connection ID.
 */
const replacementOf = ({
  id,
  name,
  scope,
}: SecretReference): readonly string[] => {
  switch (`${scope}/${name}`) {
    case "connection/gateway-key":
      return [
        `maia connection disable ${id} --expected-revision <revision from 'maia connection show ${id}'>`,
        "maia login gateway --name <new name> --base-url <url> --api-key-stdin",
        "maia connection grant set <new connection> --project <project-id> --yes",
      ];
    case "connection/github-app-key":
      return [
        `maia connection github revoke ${id} --expected-revision <revision from 'maia connection github show ${id}'>`,
        "maia connection github create --name <new name> --app-id <app-id> --installation-id <installation-id> --private-key-stdin",
      ];
    case "trigger/signing-secret":
      return [
        `maia routine trigger disable ${id} --expected-revision <revision from 'maia routine trigger list --routine <routine-id>'>`,
        "maia routine trigger add <routine-id> --yes --secret-stdin",
      ];
    default:
      return ["no command yet; a named secret is set once"];
  }
};

/** `named/<id>`, `connection/<id>/<name>`: one secret the restored store names, never its value. */
const secretLabel = ({ id, name, scope }: SecretReference): string =>
  scope === "named" ? `named/${id}` : `${scope}/${id}/${name}`;

/**
 * The secrets the restored store names. The profile that took the snapshot
 * keeps their values in its own store; any other profile, on this machine or
 * another, replaces each with its commands.
 */
const secretsText = (secrets: readonly SecretReference[]): string =>
  secrets.length === 0
    ? ""
    : [
        "Secrets stay in the store of the profile that took the snapshot. Restored onto that profile, they need nothing; onto any other profile, on this machine or another, replace each:",
        ...secrets.flatMap((secret) => [
          secretLabel(secret),
          ...replacementOf(secret).map((line) => `  ${line}`),
        ]),
        "",
      ].join("\n");

const previewText = (result: NodeSnapshotRestorePreviewResult): string => {
  const { current, liveSessions, manifest, migrates, path } = result;
  const schema = migrates
    ? `${String(manifest.schemaVersion)}, migrated to ${String(current.schemaVersion)} at the next start`
    : String(manifest.schemaVersion);
  return `${fields([
    ["Snapshot", path],
    ["Digest", `${manifest.payload.digest} (verified)`],
    ["Created", `${manifest.createdAt} by ${manifest.nodeVersion}`],
    ["Schema", schema],
    [
      "Replaces",
      `this Node's store: ${String(total(current.counts))} rows on ${current.nodeVersion}, with ${String(total(manifest.counts))} rows`,
    ],
    [
      "Live Sessions",
      liveSessions.length === 0
        ? "none"
        : `${liveSessions.join(", ")} (stop them before you restore)`,
    ],
    ["Written", "nothing; this is a preview"],
  ])}${formatRows(
    changes(current.counts, manifest.counts),
    ({ now, restored, table }) => tab([table, String(now), String(restored)]),
    CHANGES_TABLE,
  )}`;
};

const confirmText = (result: NodeSnapshotRestoreConfirmResult): string =>
  `${fields([
    ["Snapshot", result.path],
    ["Digest", result.digest],
    ["Receipt", `${result.receiptId}${result.replayed ? " (replayed)" : ""}`],
    [
      "State",
      result.state === "staged"
        ? "staged; restart this Node to apply it"
        : "applied at the Node's last start",
    ],
    ["Previous store", result.replaced],
  ])}${secretsText(result.secretsToReEnter)}`;

export const formatNodeSnapshotResult = ({
  result,
}: CliNodeSnapshotResult): string => {
  switch (result.method) {
    case "node.snapshot.create":
      return createText(result);
    case "node.snapshot.restore.preview":
      return previewText(result);
    case "node.snapshot.restore.confirm":
      return confirmText(result);
  }
};
