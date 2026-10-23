import assert from "node:assert/strict";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/sdk";

import { FORGED, leaksForged } from "../../testing/fixtures/index.js";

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

void test("formats authored Session IDs, state, revision and pagination without execution details", () => {
  const scope = {
    containerId: "container_one",
    containerRevision: "2",
    projectId: "project_one",
    projectRevision: "3",
  };
  assert.equal(
    isPresentationResult({ command: "presentation.session-list.show" }),
    true,
  );
  const text = formatPresentationResult({
    command: "presentation.session-list.show",
    result: {
      authority: "operator-local",
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: 1,
      method: "presentation.session-list.show",
      nodeInstanceId: "instance_one",
      observations: {
        items: [{ sessionId: "session_one" }],
        observedAt: "2026-09-20T00:00:05.000Z",
        stallAfterSeconds: 180,
      },
      releaseQualified: false,
      resources: {
        items: [
          {
            createdAt: "2026-09-20T00:00:00.000Z",
            id: "session_one",
            projectId: "project_one",
            revision: "4",
            schemaVersion: 4,
            state: "idle",
            updatedAt: "2026-09-20T00:00:00.000Z",
            workspaceId: "workspace_execution",
            workspaceRevision: "1",
          },
        ],
        method: "session.list",
        nextCursor: "17",
      },
      spec: {
        elements: {
          ["session_0"]: {
            children: [],
            props: { revision: "4", sessionId: "session_one" },
            type: "SessionReference",
          },
          sessions: {
            children: ["session_0"],
            props: scope,
            type: "SessionList",
          },
        },
        root: "sessions",
      },
      target: scope,
      viewId: "view_one",
    },
  });
  assert.equal(
    text,
    'Sessions (operator-local)\nsession_one\tidle\t4\nNext: "17"\n',
  );
});

const directoryNamed = (name: string) =>
  formatPresentationResult({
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
            name,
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
void test("human labels cannot emit terminal control characters", () => {
  const text = directoryNamed("one\u001B[2J\u009B\nsecond");
  assert.equal(text.includes("\u001B"), false);
  assert.equal(text.includes("\u009B"), false);
  assert.equal(text.includes("\nsecond"), false);
  assert.equal(leaksForged(directoryNamed(FORGED)), false);
});
