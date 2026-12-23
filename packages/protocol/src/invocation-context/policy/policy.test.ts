import { describe, expect, it } from "vitest";

import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";

import {
  INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
  INVOCATION_CONTEXT_ERROR_OVERRIDE_FORBIDDEN,
  MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
} from "./policy.js";
import { INVOCATION_CONTEXT_SCHEMA_VERSION } from "./version.js";

describe("invocation context bounds", () => {
  it("lets a context carry as many actions as the largest Session role holds", () => {
    const sizes = Object.values(SESSION_ROLE_OPERATIONS).map(
      ({ length }) => length,
    );
    expect(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS).toBe(Math.max(...sizes));
    sizes.forEach((size) => {
      expect(size).toBeLessThanOrEqual(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS);
    });
  });

  it("bounds the projection and sizes the attachment credential", () => {
    expect(MAX_INVOCATION_CONTEXT_PROJECTION_BYTES).toBe(16 * 1024);
    expect(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES).toBe(32);
  });
});

describe("invocation context identity", () => {
  it("names the local actor, the client principal and the show action", () => {
    expect(INVOCATION_CONTEXT_ACTOR_LOCAL_USER).toBe("actor_local_user");
    expect(INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID).toBe("client_local");
    expect(INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW).toBe("context.show");
  });

  it("writes each error code in snake case", () => {
    [
      INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
      INVOCATION_CONTEXT_ERROR_OVERRIDE_FORBIDDEN,
    ].forEach((code) => {
      expect(code).toMatch(/^[a-z]+(?:_[a-z]+)+$/u);
    });
  });

  it("versions the context schema", () => {
    expect(INVOCATION_CONTEXT_SCHEMA_VERSION).toBe(
      "maia.invocation-context/v1",
    );
  });
});
