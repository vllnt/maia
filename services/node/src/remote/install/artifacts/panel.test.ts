import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  makeRelease,
  PANEL_FILES,
  read,
  readError,
  sha256,
  useReleaseStages,
} from "./testing/release-stage.js";

useReleaseStages();

describe("release artifacts", () => {
  describe("the local panel", () => {
    it("reads each file the manifest lists, relative to panel/ beside the launcher", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      const { panel } = await read(root);
      expect(panel?.root).toBe(join(root, "panel"));
      expect(panel?.files).toEqual(
        expect.arrayContaining([
          {
            bytes: 10,
            path: "assets/index-abc123.js",
            sha256: sha256("export {};"),
          },
          {
            bytes: 15,
            path: "index.html",
            sha256: sha256("<!doctype html>"),
          },
        ]),
      );
      expect(panel?.files).toHaveLength(2);
      expect(panel?.bytes).toBe(25);
    });

    it("ships no panel when the manifest lists none, as for a release built before the panel", async () => {
      const root = await makeRelease();
      const artifacts = await read(root);
      expect(artifacts).not.toHaveProperty("panel");
    });

    it("carries the listed files alone, never another file of panel/", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await writeFile(join(root, "panel", "stray.txt"), "not listed");
      const { panel } = await read(root);
      expect(panel?.files.map(({ path }) => path)).not.toContain("stray.txt");
    });

    it("refuses a panel file that does not match the manifest", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await writeFile(join(root, "panel", "assets/index-abc123.js"), "evil();");
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message:
          "panel/assets/index-abc123.js does not match the SHA-256 in the release manifest.",
      });
    });

    it("refuses a stage that lacks a panel file the manifest lists", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await rm(join(root, "panel", "index.html"));
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining("Could not read the panel build"),
      });
    });

    it("refuses a panel without its page, which the Node would answer with 404 everywhere", async () => {
      const root = await makeRelease({
        panel: [["assets/index-abc123.js", "export {};"]],
      });
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: "The release panel has no panel/index.html.",
      });
    });

    it("refuses a panel file listed outside panel/ beside the launcher", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      const path = join(root, "maia-node.release.json");
      const manifest = JSON.parse(await readFile(path, "utf8")) as {
        artifacts: { path: string; role: string }[];
      };
      manifest.artifacts.forEach((artifact) => {
        if (artifact.path.endsWith("index.html")) {
          artifact.path = "services/node/dist/index.html";
        }
      });
      await writeFile(path, JSON.stringify(manifest));
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining(
          "is not in panel/ beside the launcher",
        ),
      });
    });

    it("refuses a panel file that is a symbolic link", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await rm(join(root, "panel", "assets/index-abc123.js"));
      await symlink(
        "/etc/hostname",
        join(root, "panel", "assets/index-abc123.js"),
      );
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining(
          "The panel build holds a symbolic link",
        ),
      });
    });
  });
});
