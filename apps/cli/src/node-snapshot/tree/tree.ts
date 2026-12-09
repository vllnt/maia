const snapshot = () => import("../index.js");

/** A snapshot of this Node's store. These `node snapshot` rows join `NODE_TREE`, which owns the `node` root command. */
export const NODE_SNAPSHOT_TREE = {
  groups: [
    ["node snapshot", "A snapshot of this Node's store, and its restore."],
  ],
  leaves: [
    [
      "node snapshot create [--out <path>]",
      1,
      "node.snapshot.create",
      "Write a snapshot of this Node's store to a new file.",
      {
        example: "maia node snapshot create --out ./node.maia-snapshot",
        remote: false,
        run: [snapshot, "runNodeSnapshotCreate"],
      },
    ],
    [
      "node snapshot restore (<path> [--command-id <id>] [--dry-run | --yes] | --preview <path> | --confirm-stdin)",
      1,
      ["node.snapshot.restore.preview", "node.snapshot.restore.confirm"],
      "Restore a snapshot onto this Node; it applies at the Node's next start.",
      {
        example: "maia node snapshot restore ./node.maia-snapshot",
        kind: "two-phase",
        remote: false,
        run: [snapshot, "runNodeSnapshotRestore"],
      },
    ],
  ],
} as const;
