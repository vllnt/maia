import { describe, expect, it } from "vitest";

import { agentExposureOf } from "../feature/index.js";
import { receiptListParametersSchema } from "../local-node/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  containerCreateConfirmParametersSchema,
  containerCreateConfirmResultSchema,
  containerCreatePreviewParametersSchema,
  containerCreatePreviewResultSchema,
  containerIndexListParametersSchema,
  containerIndexListResultSchema,
  containerListParametersSchema,
  containerListResultSchema,
  containerProjectSummarySchema,
  containerRenameConfirmParametersSchema,
  containerRenameConfirmResultSchema,
  containerRenamePreviewParametersSchema,
  containerRenamePreviewResultSchema,
  containerSchema,
  containerShowParametersSchema,
  containerShowResultSchema,
} from "./contract.js";

const at = "2026-08-21T00:00:00.000Z";
const container = {
  createdAt: at,
  id: "container_01",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: at,
} as const;
const input = { commandId: "command_01", name: "Personal" };
const rename = { ...input, containerId: container.id, expectedRevision: "1" };
const confirmation = {
  inputDigest: `sha256:${"a".repeat(64)}`,
  proof: "p".repeat(43),
};
const issued = {
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-08-21T00:02:00.000Z",
  issuedAt: at,
};
const preview = {
  ...input,
  ...issued,
  containerId: container.id,
  method: "container.create.preview",
};
const renamePreview = {
  ...rename,
  ...issued,
  method: "container.rename.preview",
};
const receipt = {
  actorId: issued.actorId,
  aggregateRevision: "1",
  commandId: input.commandId,
  createdAt: at,
  eventCursor: "1",
  method: "container.create.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: container.id, type: "container" },
  updatedAt: at,
};
const created = {
  actorId: issued.actorId,
  commandId: input.commandId,
  container,
  delivery: "new",
  inputDigest: confirmation.inputDigest,
  method: receipt.method,
  receipt,
};
const renamed = {
  ...created,
  container: { ...container, revision: "2" },
  expectedRevision: "1",
  method: "container.rename.confirm",
  receipt: {
    ...receipt,
    aggregateRevision: "2",
    method: "container.rename.confirm",
  },
};
const summary = { id: "project_01", name: "Notes", revision: "1" };
const list = {
  items: [container],
  method: "container.list",
  nextCursor: "cursor_01",
};
const show = {
  container,
  method: "container.show",
  nextCursor: "cursor_01",
  projects: [summary],
};

const cases = [
  [
    "container.list",
    { limit: 100 },
    list,
    containerListParametersSchema,
    containerListResultSchema,
  ],
  [
    "container.show",
    { containerId: container.id, limit: 100 },
    show,
    containerShowParametersSchema,
    containerShowResultSchema,
  ],
  [
    "container.create.preview",
    input,
    preview,
    containerCreatePreviewParametersSchema,
    containerCreatePreviewResultSchema,
  ],
  [
    "container.create.confirm",
    { ...input, ...confirmation },
    created,
    containerCreateConfirmParametersSchema,
    containerCreateConfirmResultSchema,
  ],
  [
    "container.rename.preview",
    rename,
    renamePreview,
    containerRenamePreviewParametersSchema,
    containerRenamePreviewResultSchema,
  ],
  [
    "container.rename.confirm",
    { ...rename, ...confirmation },
    renamed,
    containerRenameConfirmParametersSchema,
    containerRenameConfirmResultSchema,
  ],
] as const;

describe("container contract", () => {
  it("registers exactly six strict request/result mappings and confirms-only receipt filters", () => {
    cases.forEach(([method, parameters, result, inputSchema, outputSchema]) => {
      expect(inputSchema.parse(parameters)).toEqual(parameters);
      expect(outputSchema.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        inputSchema.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
      expect(
        outputSchema.safeParse({ ...result, authority: true }).success,
      ).toBe(false);
      expect(agentExposureOf(method).access).toBe(
        method === "container.list" || method === "container.show"
          ? "unsupported"
          : "human-only",
      );
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(method.endsWith(".confirm"));
    });
  });
  it("shares Project name normalization and rejects controls, empty and overlong names", () => {
    expect(
      containerCreatePreviewParametersSchema.parse({
        ...input,
        name: "  Personal  ",
      }).name,
    ).toBe("Personal");
    [
      "",
      " ",
      "a".repeat(129),
      "a\u0000b",
      "a\u007Fb",
      "a\u0085b",
      "a\u2028b",
      "a\u2029b",
    ].forEach((name) => {
      expect(
        containerCreatePreviewParametersSchema.safeParse({ ...input, name })
          .success,
      ).toBe(false);
      expect(containerSchema.safeParse({ ...container, name }).success).toBe(
        false,
      );
      expect(
        containerProjectSummarySchema.safeParse({ ...summary, name }).success,
      ).toBe(false);
    });
    expect(
      containerListResultSchema.safeParse({
        ...list,
        items: [container, { ...container, id: "container_02" }],
      }).success,
    ).toBe(true);
    expect(
      containerListResultSchema.safeParse({
        ...list,
        items: [container, container],
      }).success,
    ).toBe(false);
    expect(
      containerShowResultSchema.safeParse({
        ...show,
        projects: [summary, summary],
      }).success,
    ).toBe(false);
  });
  it("bounds pages, cursors, namespace, persisted revisions, and timestamps", () => {
    [0, 101, 1.5].forEach((limit) => {
      expect(containerListParametersSchema.safeParse({ limit }).success).toBe(
        false,
      );
      expect(
        containerShowParametersSchema.safeParse({
          containerId: container.id,
          limit,
        }).success,
      ).toBe(false);
    });
    ["", "a".repeat(257), "not a cursor", 3].forEach((afterCursor) => {
      expect(
        containerListParametersSchema.safeParse({ afterCursor, limit: 1 })
          .success,
      ).toBe(false);
      expect(
        containerListResultSchema.safeParse({
          ...list,
          nextCursor: afterCursor,
        }).success,
      ).toBe(false);
    });
    expect(
      containerListParametersSchema.parse({
        afterCursor: "cursor_01",
        limit: 1,
      }).afterCursor,
    ).toBe("cursor_01");
    expect(
      containerListResultSchema.safeParse({
        ...list,
        items: Array.from({ length: 101 }, (_, index) => ({
          ...container,
          id: `container_${String(index)}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      containerShowResultSchema.safeParse({
        ...show,
        projects: Array.from({ length: 101 }, (_, index) => ({
          ...summary,
          id: `project_${String(index)}`,
        })),
      }).success,
    ).toBe(false);
    ["workspace_01", "container_", "container_a.b"].forEach((id) => {
      expect(containerSchema.safeParse({ ...container, id }).success).toBe(
        false,
      );
    });
    ["0", "01", "-1"].forEach((revision) => {
      expect(
        containerSchema.safeParse({ ...container, revision }).success,
      ).toBe(false);
    });
    expect(
      containerSchema.safeParse({
        ...container,
        updatedAt: "2026-08-20T00:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      containerSchema.safeParse({ ...container, createdAt: "yesterday" })
        .success,
    ).toBe(false);
    expect(
      containerProjectSummarySchema.safeParse({
        ...summary,
        repositoryId: "repo_01",
      }).success,
    ).toBe(false);
  });
  it("requires exact proof/digest and forward actor/time-bound previews", () => {
    [
      { proof: "a".repeat(42) },
      { proof: "a".repeat(44) },
      { proof: "+".repeat(43) },
      { inputDigest: "a".repeat(64) },
      { inputDigest: `sha256:${"A".repeat(64)}` },
    ].forEach((patch) => {
      expect(
        containerCreateConfirmParametersSchema.safeParse({
          ...input,
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
      expect(
        containerRenameConfirmParametersSchema.safeParse({
          ...rename,
          ...confirmation,
          ...patch,
        }).success,
      ).toBe(false);
      expect(
        containerCreatePreviewResultSchema.safeParse({ ...preview, ...patch })
          .success,
      ).toBe(false);
    });
    [
      { expiresAt: at },
      { expiresAt: "2026-08-20T00:00:00.000Z" },
      { actorId: "" },
      { issuedAt: "invalid" },
    ].forEach((patch) => {
      expect(
        containerCreatePreviewResultSchema.safeParse({ ...preview, ...patch })
          .success,
      ).toBe(false);
      expect(
        containerRenamePreviewResultSchema.safeParse({
          ...renamePreview,
          ...patch,
        }).success,
      ).toBe(false);
    });
    expect(
      containerRenamePreviewParametersSchema.safeParse({
        ...rename,
        expectedRevision: "0",
      }).success,
    ).toBe(false);
  });
  it("binds receipts, CAS, create identity and replay without returning proof", () => {
    [created, renamed].forEach((output) => {
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          delivery: "duplicate",
        }).success,
      ).toBe(true);
      expect(
        localNodeSuccessResultSchema.safeParse({
          ...output,
          proof: confirmation.proof,
        }).success,
      ).toBe(false);
      [
        { actorId: "other" },
        { commandId: "other" },
        { method: "project.register" },
        { aggregateRevision: "3" },
        { target: { id: "container_other", type: "container" } },
        { target: { id: container.id, type: "workspace" } },
        { state: "failed" },
        { createdAt: "2026-08-22T00:00:00.000Z" },
      ].forEach((patch) => {
        expect(
          localNodeSuccessResultSchema.safeParse({
            ...output,
            receipt: { ...output.receipt, ...patch },
          }).success,
        ).toBe(false);
      });
    });
    expect(
      containerRenameConfirmResultSchema.safeParse({
        ...renamed,
        expectedRevision: "2",
      }).success,
    ).toBe(false);
    expect(
      containerCreateConfirmResultSchema.safeParse({
        ...created,
        container: { ...container, revision: "2" },
        receipt: { ...receipt, aggregateRevision: "2" },
      }).success,
    ).toBe(false);
  });
});

describe("container index contract", () => {
  const project = { ...summary, path: "/Users/person/notes" };
  const entry = { container, projectCount: 2, projects: [project] };
  const page = {
    items: [
      entry,
      {
        container: { ...container, id: "container_02" },
        projectCount: 0,
        projects: [],
      },
    ],
    method: "container.index.list",
    nextCursor: "cursor_1_1_a",
  };
  it("registers one strict read that records no receipt", () => {
    const parameters = { afterCursor: "cursor_1_1_a", limit: 500 };
    expect(containerIndexListParametersSchema.parse(parameters)).toEqual(
      parameters,
    );
    expect(containerIndexListResultSchema.parse(page)).toEqual(page);
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "container.index.list",
        parameters,
      }),
    ).toEqual({ method: "container.index.list", parameters });
    expect(localNodeSuccessResultSchema.parse(page)).toEqual(page);
    expect(agentExposureOf("container.index.list").access).toBe("unsupported");
    expect(
      receiptListParametersSchema.safeParse({
        limit: 1,
        method: "container.index.list",
      }).success,
    ).toBe(false);
  });
  it("keeps a Project without a repository path", () => {
    const { path: _path, ...bare } = project;
    expect(
      containerIndexListResultSchema.parse({
        ...page,
        items: [{ ...entry, projects: [bare] }],
      }).items[0]?.projects[0],
    ).toEqual(bare);
  });
  it("rejects excess fields, bad limits, empty paths and counts below the page", () => {
    [0, 501, 1.5].forEach((limit) => {
      expect(
        containerIndexListParametersSchema.safeParse({ limit }).success,
      ).toBe(false);
    });
    expect(
      containerIndexListParametersSchema.safeParse({
        actorId: "forged",
        limit: 1,
      }).success,
    ).toBe(false);
    [
      { ...page, authority: true },
      { ...page, items: [{ ...entry, extra: 1 }] },
      { ...page, items: [{ ...entry, projects: [{ ...project, path: "" }] }] },
      {
        ...page,
        items: [{ ...entry, projects: [{ ...project, repositoryId: "r" }] }],
      },
      { ...page, items: [{ ...entry, projectCount: 0 }] },
      { ...page, items: [{ ...entry, projectCount: -1 }] },
      { ...page, items: [entry, entry] },
      { ...page, items: [{ ...entry, projects: [project, project] }] },
      { ...page, nextCursor: "not a cursor" },
    ].forEach((value) => {
      expect(containerIndexListResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });
  it("bounds a page to 500 rows, counting a Workspace without Projects as one", () => {
    const empty = (index: number) => ({
      container: { ...container, id: `container_e${String(index)}` },
      projectCount: 0,
      projects: [],
    });
    const full = {
      container,
      projectCount: 499,
      projects: Array.from({ length: 499 }, (_, index) => ({
        ...summary,
        id: `project_${String(index)}`,
      })),
    };
    expect(
      containerIndexListResultSchema.safeParse({
        items: [full, empty(0)],
        method: "container.index.list",
      }).success,
    ).toBe(true);
    expect(
      containerIndexListResultSchema.safeParse({
        items: [full, empty(0), empty(1)],
        method: "container.index.list",
      }).success,
    ).toBe(false);
  });
});
