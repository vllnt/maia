import { describe, expect, it } from "vitest";

import {
  endpointHost,
  parseClaudeStatus,
  parseCodexStatus,
  parseVersion,
  readClaudeEndpoint,
  readCodexEndpoint,
} from "./parse.js";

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
    expect(
      endpointHost("https://user:pw@proxy.example.host26:8443/v1?k=s"),
    ).toBe("proxy.example.host26:8443");
    expect(endpointHost("http://127.0.0.1:8317")).toBe("127.0.0.1:8317");
    expect(endpointHost("file:///etc/passwd")).toBeUndefined();
    expect(endpointHost("not a url")).toBeUndefined();
  });

  it("reads a Claude endpoint from settings without other env values", () => {
    const settings = JSON.stringify({
      apiKeyHelper: "/Users/person/bin/print-key",
      env: {
        ["ANTHROPIC_AUTH_TOKEN"]: "secret-token",
        ["ANTHROPIC_BASE_URL"]: "https://proxy.example.host26",
      },
      hooks: {},
    });
    const endpoint = readClaudeEndpoint(settings);
    expect(endpoint).toEqual({
      credential: "helper",
      host: "proxy.example.host26",
    });
    expect(JSON.stringify(endpoint)).not.toContain("secret-token");
    expect(JSON.stringify(endpoint)).not.toContain("print-key");
    expect(
      readClaudeEndpoint(
        JSON.stringify({
          env: { ["ANTHROPIC_BASE_URL"]: "https://h.example" },
        }),
      ),
    ).toBeUndefined();
    expect(
      readClaudeEndpoint(JSON.stringify({ apiKeyHelper: "x" })),
    ).toBeUndefined();
    expect(readClaudeEndpoint("{ not json")).toBeUndefined();
  });

  it("reads the owner's Codex proxy layout with an auth command table", () => {
    const config = [
      'model = "gpt-5.5"',
      'model_provider = "tool6"',
      "",
      "[model_providers.tool6]",
      'name = "Tool7"',
      'base_url = "https://proxy.example.host26/v1"',
      'wire_api = "responses"',
      "",
      "[model_providers.tool6.auth]",
      'command = "/Users/person/bin/print-token"',
      "timeout_ms = 5000",
      "refresh_interval_ms = 300000",
      "",
      "[mcp_servers.docs]",
      'command = "npx"',
    ].join("\n");
    expect(readCodexEndpoint(config)).toEqual({
      credential: "helper",
      host: "proxy.example.host26",
    });
  });

  it("reads inline and dotted auth commands and an env key", () => {
    expect(provider(['auth = { command = "x", timeout_ms = 1 }'])).toEqual({
      credential: "helper",
      host: "127.0.0.1:8317",
    });
    expect(provider(['auth.command = "x"'])).toEqual({
      credential: "helper",
      host: "127.0.0.1:8317",
    });
    expect(provider(['env_key = "PROXY_KEY"'])).toEqual({
      credential: "env-key",
      host: "127.0.0.1:8317",
    });
    expect(provider([])).toBeUndefined();
  });

  it("treats the default provider and a provider without a table as no endpoint", () => {
    expect(readCodexEndpoint('model = "gpt-5.5"\n')).toBeUndefined();
    expect(readCodexEndpoint('model_provider = "openai"\n')).toBeUndefined();
    expect(
      readCodexEndpoint(
        '[profiles.work]\nmodel_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://h.example"\nenv_key = "K"\n',
      ),
    ).toBeUndefined();
    expect(
      readCodexEndpoint(
        'model_provider = "proxy"\n[model_providers.other]\nbase_url = "https://h.example"\nenv_key = "K"\n',
      ),
    ).toBeUndefined();
  });
});
