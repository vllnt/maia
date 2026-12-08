import type {
  NodeSnapshotCreateResult,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/sdk";

import { fields, formatRows, tab } from "../command-line/emit/index.js";

export type NodeSnapshotResult =
  NodeSnapshotCreateResult | NodeSnapshotRestorePreviewResult;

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

const previewText = (result: NodeSnapshotRestorePreviewResult): string => {
  const { current, manifest, migrates, path } = result;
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
    ["Written", "nothing; this is a preview"],
  ])}${formatRows(
    changes(current.counts, manifest.counts),
    ({ now, restored, table }) => tab([table, String(now), String(restored)]),
    CHANGES_TABLE,
  )}`;
};

export const formatNodeSnapshotResult = ({
  result,
}: CliNodeSnapshotResult): string =>
  result.method === "node.snapshot.create"
    ? createText(result)
    : previewText(result);
