import type { TreeFragment } from "../../command-tree/row/index.js";

const reference = () => import("../index.js");

/** Exact IDs for what a person calls a resource, and the current folder's scope. */
export const REFERENCE_TREE: TreeFragment = {
  groups: [["reference", "Exact IDs for names, ID prefixes and folders."]],
  leaves: [
    [
      "reference resolve <connection|container|project|session|workspace> [<reference>] [--project <project-id>]",
      1,
      "reference.resolve",
      "Resolve a name, ID prefix or the current folder to an exact ID.",
      {
        example: "maia --json reference resolve session 'Fix the build'",
        run: [reference, "runReferenceResolve"],
      },
    ],
  ],
};
