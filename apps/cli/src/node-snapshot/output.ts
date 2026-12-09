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

type SecretReferences = NodeSnapshotRestorePreviewResult["secretsToReEnter"];

/** `named/<id>`, `connection/<id>/<name>`: one secret a person sets again, never its value. */
const secretsText = (secrets: SecretReferences): string =>
  secrets.length === 0
    ? "none"
    : secrets
        .map(({ id, name, scope }) =>
          scope === "named" ? `named/${id}` : `${scope}/${id}/${name}`,
        )
        .join(", ");

const previewText = (result: NodeSnapshotRestorePreviewResult): string => {
  const { current, liveSessions, manifest, migrates, path, secretsToReEnter } =
    result;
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
    ["Secrets to re-enter", secretsText(secretsToReEnter)],
    ["Written", "nothing; this is a preview"],
  ])}${formatRows(
    changes(current.counts, manifest.counts),
    ({ now, restored, table }) => tab([table, String(now), String(restored)]),
    CHANGES_TABLE,
  )}`;
};

const confirmText = (result: NodeSnapshotRestoreConfirmResult): string =>
  fields([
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
    [
      "Secrets to re-enter",
      `${secretsText(result.secretsToReEnter)}${result.secretsToReEnter.length === 0 ? "" : " (set each with 'maia secret set')"}`,
    ],
  ]);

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
