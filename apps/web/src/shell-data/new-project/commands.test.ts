import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  projectRecord,
  refused,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { addProject, registerRepository } from "./commands";

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};

/** The operation a request names and its parameters. */
const requestOf = (sent: Sent) => {
  const payload = payloadOf(sent);
  const parameters: unknown = Reflect.get(payload, "parameters");
  return {
    method: String(Reflect.get(payload, "method")),
    parameters:
      typeof parameters === "object" && parameters !== null ? parameters : {},
  };
};

const at = "2026-12-01T06:00:00.000Z";
const SHA = "a".repeat(40);

/** One index entry: a Workspace that groups one Project. */
const indexEntry = (containerId: string, projectId: string) => ({
  container: {
    createdAt: at,
    id: containerId,
    name: containerId,
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  },
  projectCount: 1,
  projects: [{ id: projectId, name: projectId, revision: "1" }],
});

/** The Node's answer to `project.register` for `project_new`, receipted under the command the page sent. */
const registeredNew = (commandId: string) => ({
  checkoutFolder: {
    baseRevision: SHA,
    branch: "main",
    createdAt: at,
    dirty: false,
    headRevision: SHA,
    id: "checkout_new",
    locationId: "location_new",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_new",
    revision: "1",
    role: "primary",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
    workspaceId: "workspace_new",
  },
  delivery: "new",
  method: "project.register",
  project: projectRecord("project_new", "Web"),
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "1",
    method: "project.register",
    receiptId: "receipt_project_new",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_new", type: "project" },
    updatedAt: at,
  },
  repository: {
    createdAt: at,
    id: "repository_new",
    locationId: "location_new",
    name: "Web",
    projectId: "project_new",
    revision: "1",
    schemaVersion: 1,
    updatedAt: at,
    vcs: "git",
  },
  workspace: {
    createdAt: at,
    id: "workspace_new",
    kind: "local-main",
    name: "main",
    projectId: "project_new",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
  },
});

/** A Node that refuses the registration, so the test reads what the page asked and what it says back. */
const registered = async () => {
  const page = fakePage((sent) =>
    failedWith(sent, {
      code: "invalid_request",
      message: "The folder holds no Git repository.",
    }),
  );
  const failure = await Effect.runPromise(
    registerRepository({ name: "Web", path: "/code/web" }).pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const [request] = page.sent;
  if (request === undefined) throw new Error("The page sent nothing.");
  return { failure, payload: payloadOf(request) };
};

describe("adding a Project", () => {
  it("registers the folder under its name, as a new Project", async () => {
    const { payload } = await registered();
    expect(Reflect.get(payload, "method")).toBe("project.register");
    expect(Reflect.get(payload, "parameters")).toMatchObject({
      expectedRevision: "0",
      name: "Web",
      rootPath: "/code/web",
    });
  });

  it("gives the Node's refusal back in words", async () => {
    const { failure } = await registered();
    expect(`${failure.text} ${failure.detail ?? ""}`).toContain(
      "The folder holds no Git repository.",
    );
  });

  it("opens the new Project in its Workspace when the index lists it past the first page", async () => {
    expect(await addedWith(succeeded)).toStrictEqual({
      projectId: "project_new",
      workspaceId: "container_new",
    });
  });

  it("still adds the Project when a page of the index fails", async () => {
    expect(await addedWith(refused)).toStrictEqual({
      projectId: "project_new",
    });
  });
});

/** Adds `project_new` against a Node whose index lists it on its second page, answered by `second`. */
async function addedWith(
  second: (sent: Sent, result: object) => Response,
): Promise<unknown> {
  const page = fakePage((sent) => {
    const { method, parameters } = requestOf(sent);
    if (method === "project.register")
      return succeeded(
        sent,
        registeredNew(String(Reflect.get(parameters, "commandId"))),
      );
    return Reflect.get(parameters, "afterCursor") === undefined
      ? succeeded(sent, {
          items: [indexEntry("container_old", "project_old")],
          method,
          nextCursor: "cursor_1",
        })
      : second(sent, {
          items: [indexEntry("container_new", "project_new")],
          method,
        });
  });
  return Effect.runPromise(
    addProject({ name: "Web", path: "/code/web" }).pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
}
