import { afterEach, describe, expect, it, vi } from "vitest";

import { buildPiRpcLaunchPlan } from "./contract.js";

const sha = "a".repeat(64);

// Pi 0.99.2 and later sign Anthropic requests with workload identity
// federation when the environment sets these; the Node's own environment
// must not reach Pi.
const anthropicFederationVariables = [
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_ORGANIZATION_ID",
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Pi RPC launch plan", () => {
  it("builds its environment without the Node's ambient Anthropic federation variables", () => {
    anthropicFederationVariables.forEach((name) => {
      vi.stubEnv(name, `/ambient/${name}`);
    });

    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionId: "session_federation" },
      artifact: {
        entryPath: "/opt/maia/pi/dist/bundle/cli.js",
        entrySha256: sha,
        interpreterPath: "/opt/node-v24.19.0/bin/node",
        interpreterSha256: sha,
        interpreterVersion: "24.19.0",
        packageClosureSha256: sha,
        packageName: "@earendil-works/pi-coding-agent",
        packageVersion: "1.0.0",
      },
      nodePrivateRoot: "/private/maia/node",
      workingDirectory: "/private/maia/workspace",
    });

    expect(
      anthropicFederationVariables.map((name) => process.env[name]),
    ).toEqual(anthropicFederationVariables.map((name) => `/ambient/${name}`));
    expect(Object.keys(plan.environment).toSorted()).toEqual([
      "HOME",
      "LANG",
      "LC_ALL",
      "NODE_DISABLE_COMPILE_CACHE",
      "NO_COLOR",
      "PI_CODING_AGENT_DIR",
      "PI_CODING_AGENT_SESSION_DIR",
      "PI_OFFLINE",
      "PI_TELEMETRY",
      "TMPDIR",
    ]);
  });
});
