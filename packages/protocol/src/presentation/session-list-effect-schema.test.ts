import { describe, expect, it } from "vitest";

import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog/index.js";
import {
  presentationSessionListParametersEffectSchema,
  presentationSessionListResultEffectSchema,
} from "./session-list-effect-schema.js";

const input = makeEffectRuntimeSchema(
  presentationSessionListParametersEffectSchema,
);
const output = makeEffectRuntimeSchema(
  presentationSessionListResultEffectSchema,
);
const scope = {
  containerId: "container_one",
  containerRevision: "2",
  projectId: "project_one",
  projectRevision: "3",
};
const binding = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  target: { ...scope, membershipCursor: "cursor_membership" },
  viewId: "view_sessions",
};
const parameters = {
  ...binding,
  page: { afterCursor: "0", limit: 20, projectId: scope.projectId },
};
const session = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "session_one",
  projectId: scope.projectId,
  revision: "4",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-09-20T00:00:00.000Z",
  workspaceId: "workspace_execution",
  workspaceRevision: "1",
};
const root = { children: ["session_0"], props: scope, type: "SessionList" };
const reference = {
  children: [],
  props: { revision: session.revision, sessionId: session.id },
  type: "SessionReference",
};
const observations = {
  items: [{ sessionId: session.id }],
  observedAt: "2026-09-20T00:00:05.000Z",
  stallAfterSeconds: 180,
};
const liveRuntime = {
  activity: {
    declinedRequests: 0,
    eventCount: 12,
    idleMilliseconds: 800,
    lastEventAt: "2026-09-20T00:00:04.000Z",
    lastEventKind: "stream:content_block_delta",
  },
  health: "working",
  runtime: "claude-code",
  runtimeThreadId: "887b31e7-0000-4000-8000-000000000000",
  startedAt: "2026-09-20T00:00:01.000Z",
  turn: {
    elapsedMilliseconds: 3000,
    runtimeTurnId: "claude.turn.1",
    startedAt: "2026-09-20T00:00:02.000Z",
    turnId: "turn_one",
  },
};
const result = {
  ...binding,
  authority: "operator-local",
  method: "presentation.session-list.show",
  nodeInstanceId: "node_one",
  observations,
  releaseQualified: false,
  resources: { items: [session], method: "session.list", nextCursor: "17" },
  spec: {
    elements: { ["session_0"]: reference, sessions: root },
    root: "sessions",
  },
};

describe("bounded authored Session-list contract candidate", () => {
  it("keeps membership and Session cursors distinct and preserves execution Workspace identity", () => {
    expect(input.parse(parameters)).toEqual(parameters);
    expect(output.parse(result)).toEqual(result);
    expect(
      output.safeParse({
        ...result,
        observations: { ...observations, items: [] },
        resources: { items: [], method: "session.list" },
        spec: {
          elements: { sessions: { ...root, children: [] } },
          root: "sessions",
        },
      }).success,
    ).toBe(true);
  });
  it("carries live runtime state index-aligned with the listed Sessions", () => {
    const live = {
      ...result,
      observations: {
        ...observations,
        items: [{ runtime: liveRuntime, sessionId: session.id }],
      },
    };
    expect(output.parse(live)).toEqual(live);
    [
      [],
      [{ sessionId: "session_other" }],
      [{ sessionId: session.id }, { sessionId: session.id }],
      [{ runtime: { ...liveRuntime, health: "done" }, sessionId: session.id }],
    ].forEach((items) => {
      expect(
        output.safeParse({
          ...result,
          observations: { ...observations, items },
        }).success,
      ).toBe(false);
    });
  });
  it("rejects authority, foreign, whole-Node or filtered pages and malformed scope or cursors", () => {
    const variants = [
      { actorId: "actor_forged" },
      { invocation: {} },
      { generation: -1 },
      { catalogDigest: "sha256:" + "0".repeat(64) },
      { target: { ...binding.target, containerId: "project_one" } },
      { target: { ...binding.target, containerRevision: "0" } },
      { target: { ...binding.target, projectRevision: "9223372036854775808" } },
      {
        target: {
          ...binding.target,
          membershipCursor: JSON.parse("null") as unknown,
        },
      },
      { page: { ...parameters.page, projectId: "project_foreign" } },
      { page: { ...parameters.page, afterCursor: "cursor_membership" } },
      { page: { ...parameters.page, limit: 101 } },
      { page: { ...parameters.page, proof: "forged" } },
      { page: { afterCursor: "0", limit: 20 } },
      { page: { ...parameters.page, attention: true } },
      { page: { ...parameters.page, states: ["failed"] } },
    ];
    variants.forEach((extra) => {
      expect(input.safeParse({ ...parameters, ...extra }).success).toBe(false);
    });
  });
  it("rejects foreign Sessions, duplicate IDs and mismatched graph identities or revisions", () => {
    [
      { ...session, projectId: "project_foreign" },
      { ...session, revision: "5" },
      { ...session, id: "session_other" },
    ].forEach((item) => {
      expect(
        output.safeParse({
          ...result,
          resources: { ...result.resources, items: [item] },
        }).success,
      ).toBe(false);
    });
    expect(
      output.safeParse({
        ...result,
        resources: { ...result.resources, items: [session, session] },
        spec: {
          elements: {
            ["session_0"]: reference,
            ["session_1"]: reference,
            sessions: { ...root, children: ["session_0", "session_1"] },
          },
          root: "sessions",
        },
      }).success,
    ).toBe(false);
    [
      { ...scope, containerId: "container_other" },
      { ...scope, containerRevision: "3" },
      { ...scope, projectId: "project_other" },
      { ...scope, projectRevision: "4" },
    ].forEach((props) => {
      expect(
        output.safeParse({
          ...result,
          spec: {
            ...result.spec,
            elements: {
              ["session_0"]: reference,
              sessions: { ...root, props },
            },
          },
        }).success,
      ).toBe(false);
    });
  });
  it("rejects actions, unknown props, hidden/orphan/reordered and cyclic elements", () => {
    [
      {
        ["session_0"]: { ...reference, on: { press: "session.start" } },
        sessions: root,
      },
      { ["session_0"]: { ...reference, visible: true }, sessions: root },
      {
        ["session_0"]: {
          ...reference,
          props: { ...reference.props, url: "https://example.invalid" },
        },
        sessions: root,
      },
      { orphan: reference, ["session_0"]: reference, sessions: root },
      {
        ["session_1"]: reference,
        sessions: { ...root, children: ["session_1"] },
      },
      { sessions: { ...root, children: ["sessions"] } },
    ].forEach((elements) => {
      expect(
        output.safeParse({ ...result, spec: { elements, root: "sessions" } })
          .success,
      ).toBe(false);
    });
  });
});
