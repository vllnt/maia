import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SETTINGS_DATA } from "../../../testing/settings-access";
import { cliNameOf, type SectionId } from "../..";

import { executorsOf, existingWords } from "./providers";
import { SectionView } from "./section-view";

const htmlOf = (id: SectionId) =>
  renderToStaticMarkup(<SectionView data={SETTINGS_DATA} id={id} />);

const FORMER_SAMPLES: readonly SectionId[] = [
  "clis",
  "source-control",
  "node",
  "secrets",
  "workspace",
];

describe("the sections that showed sample values", () => {
  it.each(FORMER_SAMPLES)("%s shows no sample row", (id) => {
    const html = htmlOf(id);
    expect(html).not.toContain("Sample values");
    expect(html).not.toContain("stays on this page");
    expect(html).not.toContain("Grants and pools");
    expect(html).not.toContain("Settings of one Project, shown for");
  });

  it("lists the Projects the Node gave on the Workspace section", () => {
    const html = htmlOf("workspace");
    expect(html).toContain("Harbor");
    expect(html).toContain("Ledger");
  });

  it("names the CLI line where the Node offers a browser nothing", () => {
    expect(htmlOf("secrets")).toContain("Not offered by this Node yet.");
    expect(htmlOf("secrets")).toContain("maia secret set");
    expect(htmlOf("node")).toContain("maia webhooks add");
  });

  it("lists the webhooks the Node gave on the Node section, with their events and last failure", () => {
    const html = htmlOf("node");
    expect(html).toContain("https://pager.example.com/in");
    expect(html).toContain("node.health.changed · last failure: http_503");
    expect(html).toContain(
      "This page adds and removes webhooks once it connects",
    );
  });

  it("leads from Notifications to the Workspace's own Inbox, which works", () => {
    const html = htmlOf("notifications");
    expect(html).toContain(
      `href="/preview/w/${SETTINGS_DATA.workspaceId}/inbox"`,
    );
    expect(html).not.toMatch(/later version|Not offered/u);
  });

  it("opens each Project's settings and each Workspace from the Node's lists, with no preview values", () => {
    const workspace = htmlOf("workspace");
    expect(workspace).toContain("?panel=settings");
    expect(workspace).not.toMatch(/[Pp]review (values|data)/u);
    expect(workspace).toContain(
      `href="/preview/w/${SETTINGS_DATA.workspaceId}"`,
    );
  });

  it("keeps each merged section's gap on its new home, in plain words", () => {
    const workspace = htmlOf("workspace");
    expect(
      ["Members and invites", "Roles", "Teams", "Sign-in policy"].filter(
        (label) => !workspace.includes(label),
      ),
    ).toEqual([]);
    expect(htmlOf("node")).toContain("Activity log");
    expect(htmlOf("account")).toContain("Paired devices");
  });

  it("counts each CLI's accounts from the accounts the Node listed, and names the CLI", () => {
    expect(executorsOf(SETTINGS_DATA.connections)).toStrictEqual([
      { accounts: 1, enabled: 1, executor: "alpha", name: "CLI" },
      { accounts: 1, enabled: 1, executor: "beta", name: "CLI" },
      { accounts: 1, enabled: 0, executor: "gamma", name: "CLI" },
      { accounts: 1, enabled: 1, executor: "gateway", name: "Gateway" },
    ]);
    expect(cliNameOf({ executor: "alpha", executorId: "pi" })).toBe("Pi");
    expect(htmlOf("clis")).toContain("1 account, 0 on");
  });
});

/** With no Node, the gateway row copies its terminal command; the CLI row that shows what the Node found adds no button. */
const GATEWAY_COPY =
  "Copy maia login gateway --name gateway-1 --base-url &lt;url&gt; --api-key-stdin";

/** Each button's accessible label, in page order. */
const buttonsOf = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/gu)].map(
    ([, label]) => label,
  );

describe("the CLIs section", () => {
  it("shows each detected CLI's status in its tone, before the CLIs that only have an account", () => {
    const html = renderToStaticMarkup(
      <SectionView
        data={{
          ...SETTINGS_DATA,
          clis: [
            {
              executorId: "claude-code",
              kind: "alpha",
              name: "Claude Code",
              readiness: "signed-out",
              version: "2.1.0",
            },
            {
              executorId: "codex-cli",
              kind: "beta",
              name: "Codex CLI",
              readiness: "update-available",
            },
          ],
        }}
        id="clis"
      />,
    );
    const block = html.slice(html.indexOf("Coding CLIs"));
    const claude = block.slice(
      block.indexOf("Claude Code"),
      block.indexOf("Codex CLI"),
    );
    const codex = block.slice(
      block.indexOf("Codex CLI"),
      block.indexOf("Gateway"),
    );
    expect(claude).toMatch(/data-tone="broken"[^>]*>.*?Signed out/u);
    expect(claude).toContain("2.1.0 · no account");
    expect(codex).toMatch(/data-tone="needs-you"[^>]*>.*?Update available/u);
    expect(block.indexOf("Claude Code")).toBeLessThan(block.indexOf("Gateway"));
  });

  it("names what the Node found of a CLI and the person's own login, read-only", () => {
    const html = renderToStaticMarkup(
      <SectionView
        data={{
          ...SETTINGS_DATA,
          clis: [
            {
              executorId: "codex-cli",
              existing: {
                kind: "chatgpt",
                login: "signed-in",
                path: "/usr/local/bin/codex",
              },
              kind: "beta",
              name: "Codex CLI",
              readiness: "ready",
            },
          ],
        }}
        id="clis"
      />,
    );
    expect(html).toContain(
      "Found at /usr/local/bin/codex. Your own Codex CLI login is signed in with ChatGPT. Run &#x27;maia setup&#x27; on the Node&#x27;s machine to let Sessions use it. Maia reads it and never changes it.",
    );
    expect(buttonsOf(html)).toEqual([GATEWAY_COPY]);
  });
});

describe("the words for an existing CLI", () => {
  it("names the account Sessions use, a custom endpoint's host, and a login it could not read", () => {
    const path = "/usr/bin/claude";
    expect(
      existingWords("Claude Code", {
        account: "claude",
        login: "signed-in",
        path,
      }),
    ).toBe(
      "Found at /usr/bin/claude. Your own Claude Code login is signed in. Sessions can use it as account claude. Maia reads it and never changes it.",
    );
    expect(
      existingWords("Claude Code", {
        host: "proxy.example.com",
        login: "custom-endpoint",
        path,
      }),
    ).toContain("settings send requests to proxy.example.com.");
    expect(
      existingWords("Claude Code", { login: "signed-out", path }),
    ).not.toContain("maia setup");
    expect(existingWords("Claude Code", { login: "unknown", path })).toContain(
      "could not read your own Claude Code login",
    );
  });
});
