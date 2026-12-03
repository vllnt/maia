import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";
import { SESSION_DEFAULT_STALE_ERROR_CODE } from "../index.js";

import {
  sessionDefaultsShowParametersSchema as parameters,
  sessionDefaultsShowResultSchema as result,
} from "./contract.js";

const remembered = {
  executor: {
    connectionId: "connection_codex",
    effort: "high",
    kind: "codex-cli",
  },
  method: "session.defaults.show",
  projectId: "project_app",
} as const;

describe("session.defaults.show contract", () => {
  it("takes a Project or a Workspace, one of the two", () => {
    [{ projectId: "project_app" }, { workspaceId: "workspace_main" }].forEach(
      (valid) => {
        expect(parameters.parse(valid)).toEqual(valid);
      },
    );
    [
      {},
      { projectId: "" },
      { projectId: "project_app", workspaceId: "workspace_main" },
      { directory: "/home/user/app" },
      { extra: 1, projectId: "project_app" },
    ]
      .map((invalid) => parameters.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("answers the Project and the last-used executor, when there is one", () => {
    expect(result.parse(remembered)).toEqual(remembered);
    const gateway = {
      ...remembered,
      executor: {
        connectionId: "connection_gateway",
        kind: "claude-code",
        model: "provider/model-1",
      },
    };
    expect(result.parse(gateway)).toEqual(gateway);
    const { executor: _executor, ...first } = remembered;
    expect(result.parse(first)).toEqual(first);
  });

  it("holds the remembered executor to the rules of a Session's binding", () => {
    [
      { ...remembered, executor: { kind: "codex-cli" } },
      {
        ...remembered,
        executor: { ...remembered.executor, effort: "ludicrous" },
      },
      { ...remembered, executor: { ...remembered.executor, extra: 1 } },
      { ...remembered, method: "session.show" },
      { ...remembered, projectId: undefined },
      { ...remembered, path: "/home/user/app" },
    ]
      .map((invalid) => result.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("is a read with no receipt that names its stale refusal", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "session.defaults.show",
        parameters: { workspaceId: "workspace_main" },
      }).method,
    ).toBe("session.defaults.show");
    const operation = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "session.defaults.show",
    );
    expect(operation?.policy).toMatchObject({
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      receipt: "none",
      risk: "read",
    });
    expect(operation?.projections.cli).toBe(true);
    expect(SESSION_DEFAULT_STALE_ERROR_CODE).toBe("session_default_stale");
  });
});
