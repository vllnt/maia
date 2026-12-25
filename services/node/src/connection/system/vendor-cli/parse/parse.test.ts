import { isEndpointBaseUrl } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  endpointHost,
  parseClaudeStatus,
  parseCodexStatus,
  parseCodexVersion,
  parseVersion,
  readClaudeEndpoint,
  readClaudeEndpointLaunch,
  readCodexEndpoint,
} from "./parse.js";

/** Claude settings that name `baseUrl` beside a helper. */
const withBaseUrl = (baseUrl: string) =>
  JSON.stringify({
    apiKeyHelper: "/opt/bin/print-key",
    env: { ["ANTHROPIC_BASE_URL"]: baseUrl },
  });

/** `claude auth status --json` as Claude Code 2.1.287 prints it, identity included. */
const claudeSignedIn = JSON.stringify({
  apiProvider: "firstParty",
  authMethod: "claude.ai",
  email: "person@example.com",
  loggedIn: true,
  orgId: "org_secret",
  subscriptionType: "max",
});
const claudeSignedOut = JSON.stringify({
  apiProvider: "firstParty",
  authMethod: "none",
  configDirectory: "/Users/person/.claude",
  loggedIn: false,
});

describe("vendor status output", () => {
  it("reads versions from both CLIs", () => {
    expect(parseVersion("2.1.287 (Claude Code)\n")).toBe("2.1.287");
    expect(parseVersion("codex-cli 0.160.0\n")).toBe("0.160.0");
    expect(parseVersion("no version here")).toBeUndefined();
  });

  it("reads Codex's version from its own line alone", () => {
    expect(parseCodexVersion("codex-cli 0.160.0\n")).toBe("0.160.0");
    expect(parseCodexVersion("codex-cli v0.160.0-rc.1+b\n")).toBe(
      "0.160.0-rc.1+b",
    );
    expect(
      parseCodexVersion("Update available: 0.170.0\ncodex-cli 0.100.0\n"),
    ).toBe("0.100.0");
    expect(parseCodexVersion("0.160.0\n")).toBeUndefined();
    expect(parseCodexVersion("codex-cli 0.160.0 (beta)\n")).toBeUndefined();
    const build = [15, 15, 15, 8].map((size) => "b".repeat(size)).join(".");
    expect(parseCodexVersion(`codex-cli 0.160.0+${build}`)).toBe(
      `0.160.0+${build}`,
    );
    expect(parseCodexVersion(`codex-cli 0.160.0+${build}b`)).toBeUndefined();
  });

  it.each([
    "codex-cli 0.160.0+834729105638472910563847",
    "codex-cli 0.160.1-834729105638472910563847",
    "codex-cli 100000.0.0",
    `codex-cli 0.160.0-${"a".repeat(17)}`,
  ])("repeats no long digit run or identifier of %j", (output) => {
    expect(parseCodexVersion(output)).toBeUndefined();
  });

  it("keeps the Claude sign-in method and drops the account", () => {
    const signedIn = parseClaudeStatus(0, claudeSignedIn);
    expect(signedIn).toEqual({
      accountKind: "claude.ai",
      auth: "vendor-login",
    });
    expect(JSON.stringify(signedIn)).not.toContain("person@example.com");
    expect(parseClaudeStatus(1, claudeSignedOut)).toEqual({ auth: "none" });
    expect(
      parseClaudeStatus(
        0,
        JSON.stringify({ authMethod: "api_key_helper", loggedIn: true }),
      ),
    ).toEqual({ accountKind: "api_key_helper", auth: "vendor-login" });
  });

  it("reads unexpected Claude output as unknown", () => {
    expect(parseClaudeStatus(0, "Not JSON")).toEqual({ auth: "unknown" });
    expect(parseClaudeStatus(1, claudeSignedIn)).toEqual({ auth: "unknown" });
    expect(parseClaudeStatus(0, claudeSignedOut)).toEqual({ auth: "unknown" });
    expect(
      parseClaudeStatus(
        0,
        JSON.stringify({ authMethod: "Person@Example.com", loggedIn: true }),
      ),
    ).toEqual({ auth: "vendor-login" });
  });

  it("reads Codex sign-in kinds and never the masked key", () => {
    expect(parseCodexStatus(0, "Logged in using ChatGPT\n")).toEqual({
      accountKind: "chatgpt",
      auth: "vendor-login",
    });
    const key = parseCodexStatus(
      0,
      "Logged in using an API key - sk-proj-***abcd\n",
    );
    expect(key).toEqual({ accountKind: "api-key", auth: "vendor-login" });
    expect(JSON.stringify(key)).not.toContain("abcd");
    const configured = parseCodexStatus(
      0,
      "API key configured - fake-tes***00000\nAuthentication is checked when you send a request.\n",
    );
    expect(configured).toEqual({
      accountKind: "api-key",
      auth: "vendor-login",
    });
    expect(JSON.stringify(configured)).not.toContain("fake");
    expect(parseCodexStatus(1, "Not logged in\n")).toEqual({ auth: "none" });
    expect(parseCodexStatus(0, "Not logged in\n")).toEqual({ auth: "unknown" });
    expect(parseCodexStatus(2, "error: unexpected\n")).toEqual({
      auth: "unknown",
    });
  });
});

const provider = (lines: readonly string[]) =>
  readCodexEndpoint(
    [
      "model_provider = 'proxy'",
      '[model_providers."proxy"]',
      'base_url = "http://127.0.0.1:8317/v1"',
      ...lines,
    ].join("\n"),
  );

describe("custom endpoints", () => {
  it("keeps a URL's host and port alone", () => {
    expect(endpointHost("https://user:pw@proxy.example.test:8443/v1?k=s")).toBe(
      "proxy.example.test:8443",
    );
    expect(endpointHost("http://127.0.0.1:8317")).toBe("127.0.0.1:8317");
    expect(endpointHost("file:///etc/passwd")).toBeUndefined();
    expect(endpointHost("not a url")).toBeUndefined();
  });

  it("reads a Claude endpoint from settings without other env values", () => {
    const settings = JSON.stringify({
      apiKeyHelper: "/Users/person/bin/print-key",
      env: {
        ["ANTHROPIC_AUTH_TOKEN"]: "secret-token",
        ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test",
      },
      hooks: {},
    });
    const endpoint = readClaudeEndpoint(settings);
    expect(endpoint).toEqual({
      endpoint: {
        credential: "helper",
        hint: "maia login gateway --name <name> --base-url https://proxy.example.test --api-key-stdin",
        host: "proxy.example.test",
      },
      kind: "endpoint",
    });
    expect(JSON.stringify(endpoint)).not.toContain("secret-token");
    expect(JSON.stringify(endpoint)).not.toContain("print-key");
    expect(
      readClaudeEndpoint(
        JSON.stringify({
          env: { ["ANTHROPIC_BASE_URL"]: "https://h.example" },
        }),
      ),
    ).toEqual({ kind: "unreadable" });
    expect(readClaudeEndpoint(JSON.stringify({ apiKeyHelper: "x" }))).toEqual({
      kind: "none",
    });
    expect(readClaudeEndpoint("{ not json")).toEqual({ kind: "unreadable" });
  });

  it("hands a worker launch the base URL and helper alone, and nothing for an unreadable endpoint", () => {
    const launch = readClaudeEndpointLaunch(
      JSON.stringify({
        apiKeyHelper: "/opt/bin/print-key",
        env: {
          ["ANTHROPIC_AUTH_TOKEN"]: "fixture-secret-token",
          ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test:8317/v1",
        },
        hooks: {},
      }),
    );
    expect(launch).toEqual({
      apiKeyHelper: "/opt/bin/print-key",
      baseUrl: "https://proxy.example.test:8317/v1",
      host: "proxy.example.test:8317",
    });
    expect(
      readClaudeEndpointLaunch(
        JSON.stringify({
          env: { ["ANTHROPIC_BASE_URL"]: "https://h.example" },
        }),
      ),
    ).toBeUndefined();
    expect(
      readClaudeEndpointLaunch(
        JSON.stringify({
          apiKeyHelper: "x",
          env: { ["ANTHROPIC_BASE_URL"]: 7 },
        }),
      ),
    ).toBeUndefined();
    expect(readClaudeEndpointLaunch("{ not json")).toBeUndefined();
  });

  it.each([
    [
      "https://proxy.example.test/",
      "https://proxy.example.test",
      "proxy.example.test",
    ],
    [
      "https://proxy.example.test:8317/v1/",
      "https://proxy.example.test:8317/v1",
      "proxy.example.test:8317",
    ],
    [
      "https://PROXY.Example.test:8317/v1",
      "https://proxy.example.test:8317/v1",
      "proxy.example.test:8317",
    ],
    [
      "https://proxy.example.test:443/v1",
      "https://proxy.example.test/v1",
      "proxy.example.test",
    ],
    ["http://127.0.0.1:80/v1/", "http://127.0.0.1/v1", "127.0.0.1"],
  ])(
    "records %s for setup and hands a launch the same base URL in canonical form",
    (baseUrl, canonical, host) => {
      const settings = withBaseUrl(baseUrl);
      expect(readClaudeEndpoint(settings)).toMatchObject({
        endpoint: { host },
        kind: "endpoint",
      });
      expect(readClaudeEndpointLaunch(settings)).toEqual({
        apiKeyHelper: "/opt/bin/print-key",
        baseUrl: canonical,
        host,
      });
      expect(isEndpointBaseUrl(canonical)).toBe(true);
    },
  );

  it.each([
    ["credentials", "https://user:fixture-secret@proxy.example.test"],
    ["a user name", "https://fixture-secret@proxy.example.test"],
    ["a query", "https://proxy.example.test/v1?key=fixture-secret"],
    ["an empty query", "https://proxy.example.test/v1?"],
    ["a fragment", "https://proxy.example.test/v1#fixture-secret"],
    ["plain http to another host", "http://proxy.example.test/v1"],
    ["two trailing slashes", "https://proxy.example.test/v1//"],
    ["a tab the parser would drop", "https://proxy.example\t.test/v1"],
    ["another scheme", "ftp://proxy.example.test/v1"],
    ["over 2048 characters", `https://proxy.example.test/${"a".repeat(2048)}`],
  ])(
    "reads a base URL with %s as unreadable at setup and gives a launch none",
    (_, baseUrl) => {
      const settings = withBaseUrl(baseUrl);
      expect(readClaudeEndpoint(settings)).toEqual({ kind: "unreadable" });
      expect(readClaudeEndpointLaunch(settings)).toBeUndefined();
    },
  );

  it("suggests gateway login with a safe detected Claude URL and no credentials", () => {
    const result = readClaudeEndpoint(
      JSON.stringify({
        apiKeyHelper: "print-secret-helper",
        env: {
          ["ANTHROPIC_AUTH_TOKEN"]: "fixture-secret-token",
          ["ANTHROPIC_BASE_URL"]: "http://127.0.0.1:8317/v1/",
        },
      }),
    );
    expect(result).toMatchObject({
      endpoint: {
        hint: "maia login gateway --name <name> --base-url http://127.0.0.1:8317 --api-key-stdin",
      },
    });
    expect(JSON.stringify(result)).not.toContain("fixture-secret-token");
    expect(JSON.stringify(result)).not.toContain("print-secret-helper");
  });

  it.each([
    ["http://[::1]:8317/v1", "http://[::1]:8317"],
    ["https://proxy.example/[abc]", "https://proxy.example/[abc]"],
  ])(
    "quotes gateway URL %s for shells with bracket expansion",
    (baseUrl, root) => {
      expect(
        readClaudeEndpoint(
          JSON.stringify({
            apiKeyHelper: "helper",
            env: { ["ANTHROPIC_BASE_URL"]: baseUrl },
          }),
        ),
      ).toMatchObject({
        endpoint: {
          hint: `maia login gateway --name <name> --base-url '${root}' --api-key-stdin`,
        },
      });
    },
  );

  it.each([
    "https://proxy.example/$(fixture-secret)",
    "https://proxy.example/%66ixture-secret",
    "https://proxy.example/foo//v1",
    "https://proxy.example/v1/v1",
  ])("uses a placeholder for an unsafe gateway URL: %s", (baseUrl) => {
    const result = readClaudeEndpoint(
      JSON.stringify({
        apiKeyHelper: "helper",
        env: { ["ANTHROPIC_BASE_URL"]: baseUrl },
      }),
    );
    expect(result).toMatchObject({
      endpoint: {
        hint: "maia login gateway --name <name> --base-url <url> --api-key-stdin",
      },
    });
    expect(JSON.stringify(result)).not.toContain("fixture-secret");
  });

  it("reads the owner's Codex proxy layout with an auth command table", () => {
    const config = [
      'model = "gpt-5.5"',
      'model_provider = "proxy"',
      "",
      "[model_providers.proxy]",
      'name = "Model proxy"',
      'base_url = "https://proxy.example.test/v1"',
      'wire_api = "responses"',
      "",
      "[model_providers.proxy.auth]",
      'command = "/Users/person/bin/print-token"',
      "timeout_ms = 5000",
      "refresh_interval_ms = 300000",
      "",
      "[mcp_servers.docs]",
      'command = "npx"',
    ].join("\n");
    expect(readCodexEndpoint(config)).toEqual({
      endpoint: { credential: "helper", host: "proxy.example.test" },
      kind: "endpoint",
    });
  });

  it("reads inline and dotted auth commands and an env key", () => {
    expect(provider(['auth = { command = "x", timeout_ms = 1 }'])).toEqual({
      endpoint: { credential: "helper", host: "127.0.0.1:8317" },
      kind: "endpoint",
    });
    expect(provider(['auth.command = "x"'])).toEqual({
      endpoint: { credential: "helper", host: "127.0.0.1:8317" },
      kind: "endpoint",
    });
    expect(provider(['env_key = "PROXY_KEY"'])).toEqual({
      endpoint: { credential: "env-key", host: "127.0.0.1:8317" },
      kind: "endpoint",
    });
    expect(provider([])).toEqual({ kind: "unreadable" });
  });

  it("treats the default provider and a provider without a table as no endpoint", () => {
    expect(readCodexEndpoint('model = "gpt-5.5"\n')).toEqual({ kind: "none" });
    expect(readCodexEndpoint('model_provider = "openai"\n')).toEqual({
      kind: "none",
    });
    expect(readCodexEndpoint("model_provider = proxy\n")).toEqual({
      kind: "unreadable",
    });
    expect(
      readCodexEndpoint(
        '[profiles.work]\nmodel_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://h.example"\nenv_key = "K"\n',
      ),
    ).toEqual({ kind: "none" });
    expect(
      readCodexEndpoint(
        'model_provider = "proxy"\n[model_providers.other]\nbase_url = "https://h.example"\nenv_key = "K"\n',
      ),
    ).toEqual({ kind: "unreadable" });
    expect(
      readCodexEndpoint(
        'model_provider = "proxy"\n[[model_providers.proxy.extra]]\nbase_url = "https://h.example"\nenv_key = "K"\n',
      ),
    ).toEqual({ kind: "unreadable" });
    expect(
      readCodexEndpoint(`${"x = 1\n".repeat(10_001)}model_provider = "p"`),
    ).toEqual({ kind: "unreadable" });
  });
});
