import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  nativeLocation,
  requireWorkerOutsideDenials,
} from "./worker-folders.js";

let root = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-worker-folders-")));
  await mkdir(join(root, "state", "accounts"), { recursive: true });
  await mkdir(join(root, "runtime"));
  await mkdir(join(root, "worktree"));
  await symlink(join(root, "state"), join(root, "state-link"));
});

afterAll(async () => {
  if (root !== "") await rm(root, { force: true, recursive: true });
});

/** The refusal code of a launch with these folders, or "allowed". */
const verdict = (folders: readonly string[], stateRoot = join(root, "state")) =>
  Effect.runPromise(
    requireWorkerOutsideDenials({
      denials: [join(root, "runtime")],
      folders,
      stateRoot,
    }).pipe(
      Effect.as("allowed"),
      Effect.catch((error) => Effect.succeed(error.code)),
    ),
  );

describe("worker folders and the Node's private folders", () => {
  it("names where a path lies through its links, the part not created yet included", () => {
    expect(nativeLocation(join(root, "state-link", "new", "file"))).toBe(
      join(root, "state", "new", "file"),
    );
  });

  it("refuses a worktree or start folder that is a private folder or lies in one, through a link too, and allows one beside them", async () => {
    expect(
      await Promise.all([
        verdict([join(root, "state")]),
        verdict([join(root, "worktree"), join(root, "state", "accounts")]),
        verdict([join(root, "state-link", "accounts")]),
        verdict([join(root, "runtime")]),
        verdict([join(root, "worktree")], join(root, "state-link")),
        verdict([join(root, "worktree")], "state"),
        verdict([join(root, "worktree")]),
      ]),
    ).toEqual([
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
      "allowed",
      "configuration_invalid",
      "allowed",
    ]);
  });
});
