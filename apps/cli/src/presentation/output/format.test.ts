import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/sdk";

import { formatPresentationResult, isPresentationResult } from "./format.js";

void test("formats an empty directory honestly and rejects non-presentation tags", () => {
  assert.equal(
    isPresentationResult({ command: "presentation.workspace-directory.show" }),
    true,
  );
  assert.equal(
    isPresentationResult({ command: "presentation.shutdown" }),
    false,
  );
  const text = formatPresentationResult({
    command: "presentation.workspace-directory.show",
    result: {
      authority: "operator-local",
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: 0,
      method: "presentation.workspace-directory.show",
      nodeInstanceId: "instance_one",
      releaseQualified: false,
      resources: { items: [], method: "container.list" },
      spec: {
        elements: {
          directory: { children: [], props: {}, type: "WorkspaceDirectory" },
        },
        root: "directory",
      },
      viewId: "view_one",
    },
  });
  assert.equal(text, "Workspace directory (operator-local)\n");
});

void test("human labels cannot emit terminal control characters", () => {
  const text = formatPresentationResult({
    command: "presentation.workspace-directory.show",
    result: {
      authority: "operator-local",
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: 0,
      method: "presentation.workspace-directory.show",
      nodeInstanceId: "instance_one",
      releaseQualified: false,
      resources: {
        items: [
          {
            createdAt: "2026-09-20T00:00:00.000Z",
            id: "container_one",
            name: "one\u001B[2J\u009B\nsecond",
            revision: "1",
            schemaVersion: "maia.container/v1",
            updatedAt: "2026-09-20T00:00:00.000Z",
          },
        ],
        method: "container.list",
      },
      spec: {
        elements: {
          directory: {
            children: ["workspace_0"],
            props: {},
            type: "WorkspaceDirectory",
          },
          ["workspace_0"]: {
            children: [],
            props: { containerId: "container_one", revision: "1" },
            type: "WorkspaceReference",
          },
        },
        root: "directory",
      },
      viewId: "view_one",
    },
  });
  assert.equal(text.includes("\u001B"), false);
  assert.equal(text.includes("\u009B"), false);
  assert.equal(text.includes("\nsecond"), false);
});
