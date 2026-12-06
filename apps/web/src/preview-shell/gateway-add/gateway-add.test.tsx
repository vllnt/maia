import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConnectionRecord } from "../settings";
import { SectionView } from "../settings/sections";
import { SETTINGS_DATA } from "../testing/settings";

import {
  DEFAULT_KEY_ENV,
  type GatewayAdd,
  GatewayAddContext,
  type GatewayAddState,
  gatewayErrors,
  GatewayFields,
  stdinCommand,
} from ".";

const GATEWAY: ConnectionRecord = {
  connectionId: "connection_gateway_one",
  executor: "gateway",
  maxConcurrentSessions: 4,
  name: "gateway-1",
  state: "enabled",
};

const page = (
  <SectionView
    data={{ ...SETTINGS_DATA, clis: [], connections: [GATEWAY] }}
    id="clis"
  />
);

const withHook = (state: GatewayAddState) => {
  const hook = (): GatewayAdd => ({
    add: () => {
      // A static render never adds.
    },
    reset: () => {
      // A static render never resets.
    },
    state,
  });
  return renderToStaticMarkup(
    <GatewayAddContext value={hook}>{page}</GatewayAddContext>,
  );
};

const TAKEN = new Set(["gateway-1"]);
const VALID = {
  apiKeyEnv: DEFAULT_KEY_ENV,
  baseUrl: "http://127.0.0.1:8080",
  name: "gateway-2",
};

describe("adding a gateway from Settings", () => {
  it("names the terminal command under the next free name where the page may not add one", () => {
    const html = renderToStaticMarkup(page);
    expect(html).toContain(
      "maia login gateway --name gateway-2 --base-url &lt;url&gt; --api-key-stdin",
    );
    expect(html).not.toContain(">Add a gateway</button>");
    expect(html).toContain("Disabling an account or signing one out");
  });

  it("offers the dialog where the page talks to a Node, and keeps it closed until asked", () => {
    const html = withHook({ status: "idle" });
    expect(html).toContain(">Add a gateway</button>");
    expect(html).not.toContain("Key variable");
  });

  it("shows the Node's receipt once it stored the gateway", () => {
    expect(
      withHook({
        status: "done",
        value: "Added gateway gateway-2. Receipt receipt_gateway.",
      }),
    ).toContain("Added gateway gateway-2. Receipt receipt_gateway.");
  });
});

describe("the add-a-gateway fields", () => {
  const render = (errors = {}) =>
    renderToStaticMarkup(
      <GatewayFields
        errors={errors}
        onChange={() => {
          // A static render never changes.
        }}
        values={VALID}
      />,
    );

  it("asks for a name, a base URL and the variable that holds the key, never the key", () => {
    const html = render();
    expect(html.match(/<label/gu)).toHaveLength(3);
    expect(html).toContain(">Name</label>");
    expect(html).toContain(">Base URL</label>");
    expect(html).toContain(">Key variable</label>");
    expect(html).toContain(`value="${DEFAULT_KEY_ENV}"`);
    expect(html).not.toContain('type="password"');
    expect(html).not.toMatch(/>API key</u);
    expect(html).toContain("never copies it");
  });

  it("builds the stdin command from the typed name and URL", () => {
    expect(render()).toContain(
      "maia login gateway --name gateway-2 --base-url http://127.0.0.1:8080 --api-key-stdin",
    );
  });

  it("shows each field's problem in words", () => {
    const html = render(
      gatewayErrors({ apiKeyEnv: "HOME", baseUrl: "", name: "Gate" }, TAKEN),
    );
    expect(html).toContain("Enter the gateway&#x27;s base URL.");
    expect(html).toContain(
      "The name uses lower-case letters, digits and dashes",
    );
    expect(html).toContain("MAIA_GATEWAY_API_KEY_&lt;SUFFIX&gt;");
    expect(html).toContain('aria-invalid="true"');
  });
});

describe("checking a gateway before it goes to the Node", () => {
  it("accepts a loopback http URL, an https one and a suffixed variable", () => {
    expect(gatewayErrors(VALID, TAKEN)).toEqual({});
    expect(
      gatewayErrors(
        {
          apiKeyEnv: "MAIA_GATEWAY_API_KEY_TEAM_B",
          baseUrl: "https://gateway.example.com/openai",
          name: "team-b",
        },
        TAKEN,
      ),
    ).toEqual({});
  });

  it("refuses what the Node refuses, in the CLI's words", () => {
    const urlError = (baseUrl: string) =>
      gatewayErrors({ ...VALID, baseUrl }, TAKEN).baseUrl;
    expect(urlError("https://gateway.example.com/v1")).toBe(
      "Leave '/v1' out of the base URL; Maia adds it for each request.",
    );
    [
      "http://gateway.example.com",
      "https://user:pass@gateway.example.com",
      "https://gateway.example.com/?a=1",
      "https://gateway.example.com/#a",
      "https://gateway.example.com/path/",
    ].forEach((url) => {
      expect(urlError(url), url).toBe(
        "The base URL must be https, or http to a loopback host, without credentials, query, fragment, trailing slash or '/v1'.",
      );
    });
    expect(gatewayErrors({ ...VALID, name: "gateway-1" }, TAKEN).name).toBe(
      "An account already has this name.",
    );
    expect(
      gatewayErrors({ ...VALID, apiKeyEnv: "OPENAI_API_KEY" }, TAKEN).apiKeyEnv,
    ).toMatch(/^Name MAIA_GATEWAY_API_KEY or/u);
  });

  it("quotes a URL the shell would read otherwise, and marks what is missing", () => {
    expect(stdinCommand("gw", "http://[::1]:8080")).toBe(
      "maia login gateway --name gw --base-url 'http://[::1]:8080' --api-key-stdin",
    );
    expect(stdinCommand("", "")).toBe(
      "maia login gateway --name <name> --base-url <url> --api-key-stdin",
    );
  });
});
