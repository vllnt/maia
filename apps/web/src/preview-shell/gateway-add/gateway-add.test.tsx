import { Dialog } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConnectionRecord } from "../settings";
import { SectionView } from "../settings/sections";
import { SETTINGS_DATA } from "../testing/settings-access";

import { GatewayForm } from "./view";

import {
  DEFAULT_KEY_ENV,
  type GatewayAdd,
  GatewayAddContext,
  type GatewayAddState,
  gatewayErrors,
  stdinCommand,
  takeValue,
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

const flowIn = (state: GatewayAddState, takesKey = false): GatewayAdd => ({
  add: () => {
    // A static render never adds.
  },
  reset: () => {
    // A static render never resets.
  },
  state,
  ...(takesKey ? { takesKey: true as const } : {}),
});

const withHook = (state: GatewayAddState) =>
  renderToStaticMarkup(
    <GatewayAddContext value={() => flowIn(state)}>{page}</GatewayAddContext>,
  );

/** The dialog's form in an open dialog, as the row shows it; `takesKey` on the Desktop's page of its own Node. */
const dialog = (state: GatewayAddState, takesKey = false) =>
  renderToStaticMarkup(
    <Dialog open>
      <GatewayForm
        flow={flowIn(state, takesKey)}
        onCancel={() => {
          // A static render never cancels.
        }}
        suggested="gateway-2"
        taken={TAKEN}
      />
    </Dialog>,
  );

const TAKEN = new Set(["gateway-1"]);
const VALID = {
  apiKeyEnv: DEFAULT_KEY_ENV,
  baseUrl: "http://127.0.0.1:8080",
  name: "gateway-2",
};
const REMOTE =
  "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.";

describe("adding a gateway from Settings", () => {
  it("names the terminal command under the next free name where the page may not add one", () => {
    const html = renderToStaticMarkup(page);
    expect(html).toContain("An OpenAI- or Anthropic-compatible gateway");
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

  it("keeps the button from a second add while one is in flight", () => {
    expect(withHook({ status: "running" })).toMatch(
      /<button[^>]*disabled=""[^>]*>Add a gateway<\/button>/u,
    );
  });

  it("shows the Node's receipt, and a refusal that came after the dialog closed", () => {
    expect(
      withHook({
        status: "done",
        value: "Added gateway gateway-2. Receipt receipt_gateway.",
      }),
    ).toContain("Added gateway gateway-2. Receipt receipt_gateway.");
    expect(
      withHook({ status: "failed", text: "The Node refused the request." }),
    ).toContain('role="alert">The Node refused the request.</p>');
  });
});

describe("the add-a-gateway dialog", () => {
  it("asks for a name, a base URL and the variable that holds the key, never the key", () => {
    const html = dialog({ status: "idle" });
    expect(html.match(/<label/gu)).toHaveLength(3);
    expect(html).toContain(">Name</label>");
    expect(html).toContain(">Base URL</label>");
    expect(html).toContain(">Key variable</label>");
    expect(html).toContain('value="gateway-2"');
    expect(html).toContain(`value="${DEFAULT_KEY_ENV}"`);
    expect(html).not.toContain('type="password"');
    expect(html).not.toMatch(/>API key</u);
    expect(html).toContain("never copies it");
    expect(html).toContain(
      "maia login gateway --name gateway-2 --base-url &lt;url&gt; --api-key-stdin",
    );
  });

  it("takes the key itself in a masked field it never fills, on a page that may take it", () => {
    const html = dialog({ status: "idle" }, true);
    expect(html.match(/<label/gu)).toHaveLength(3);
    expect(html).toContain(">API key</label>");
    expect(html).not.toContain("Key variable");
    expect(html).not.toContain(DEFAULT_KEY_ENV);
    // Uncontrolled: the key stays in the field until submit reads it.
    const field = /<input[^>]*type="password"[^>]*>/u.exec(html)?.[0];
    expect(field).toContain('name="apiKey"');
    expect(field).not.toContain("value=");
    expect(html).toContain("secret store");
    expect(html).toContain(
      "maia login gateway --name gateway-2 --base-url &lt;url&gt; --api-key-stdin",
    );
  });

  it("shows the Node's refusal in its words, and waits while the Node answers", () => {
    expect(
      dialog({ status: "failed", text: "The Node refused the request." }),
    ).toContain('role="alert">The Node refused the request.</p>');
    expect(dialog({ status: "running" })).toMatch(
      /<button[^>]*disabled=""[^>]*>Adding…<\/button>/u,
    );
  });
});

describe("checking a gateway before it goes to the Node", () => {
  it("accepts a gateway on the Node's loopback with a suffixed variable", () => {
    expect(gatewayErrors(VALID, TAKEN)).toEqual({});
    expect(
      gatewayErrors(
        {
          apiKeyEnv: "MAIA_GATEWAY_API_KEY_TEAM_B",
          baseUrl: "https://localhost:8443/openai",
          name: "team-b",
        },
        TAKEN,
      ),
    ).toEqual({});
  });

  it("checks no variable for an ask whose key goes beside it", () => {
    expect(
      gatewayErrors({ baseUrl: VALID.baseUrl, name: VALID.name }, TAKEN),
    ).toEqual({});
  });

  it("refuses what the Node refuses, a remote gateway included, in its words", () => {
    const urlError = (baseUrl: string) =>
      gatewayErrors({ ...VALID, baseUrl }, TAKEN).baseUrl;
    expect(urlError("")).toBe("Enter the gateway's base URL.");
    expect(urlError("http://127.0.0.1:8080/v1")).toBe(
      "Leave '/v1' out of the base URL; Maia adds it for each request.",
    );
    [
      "http://gateway.example.com",
      "https://user:pass@gateway.example.com",
      "https://gateway.example.com/?a=1",
      "https://gateway.example.com/path/",
    ].forEach((url) => {
      expect(urlError(url), url).toBe(
        "The base URL must be https, or http to a loopback host, without credentials, query, fragment, trailing slash or '/v1'.",
      );
    });
    expect(urlError("https://gateway.example.com")).toBe(REMOTE);
    expect(gatewayErrors({ ...VALID, name: "gateway-1" }, TAKEN).name).toBe(
      "An account already has this name.",
    );
    expect(gatewayErrors({ ...VALID, name: "Gate" }, TAKEN).name).toMatch(
      /^The name uses lower-case letters/u,
    );
    expect(
      gatewayErrors({ ...VALID, apiKeyEnv: "OPENAI_API_KEY" }, TAKEN).apiKeyEnv,
    ).toMatch(/^Name MAIA_GATEWAY_API_KEY or/u);
  });

  it("takes a masked field's value once and leaves the field empty", () => {
    const field = { value: "  fake-key-4Rt8-never-kept \n" };
    expect(takeValue(field)).toBe("fake-key-4Rt8-never-kept");
    expect(field.value).toBe("");
    expect(takeValue(field)).toBe("");
  });

  it("builds the stdin command for any URL, quoting one the shell would read otherwise", () => {
    expect(stdinCommand("gw", "https://gateway.example.com")).toBe(
      "maia login gateway --name gw --base-url https://gateway.example.com --api-key-stdin",
    );
    expect(stdinCommand("gw", "http://[::1]:8080")).toBe(
      "maia login gateway --name gw --base-url 'http://[::1]:8080' --api-key-stdin",
    );
  });
});
