import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../host/index.js";
import { answerFrom, FIXTURE_NODE } from "../testing/fixture-node.js";
import { scriptedReads } from "../testing/scripted-reads.js";

import { AppShell } from "./app-shell.js";
import { screenOf } from "./use-screen.js";

const shell = (skewed: boolean) =>
  renderToStaticMarkup(
    <HostProvider
      value={{ ...scriptedReads(answerFrom(FIXTURE_NODE)).host, skewed }}
    >
      <AppShell />
    </HostProvider>,
  );

describe("the app shell", () => {
  it("names the Node and lists the three screens as links, the first current", () => {
    const html = shell(false);
    expect(html).toContain("Local Node");
    expect(html).toContain('<nav aria-label="Primary"');
    expect(html).toContain(
      'aria-current="page" href="?screen=agents">Agents</a>',
    );
    expect(html).toContain('href="?screen=routines">Routines</a>');
    expect(html).toContain('href="?screen=interactions">Interactions</a>');
    expect(html).toContain("<h1>Agents</h1>");
  });

  it("collapses the navigation behind a button that says whether it is open", () => {
    const html = shell(false);
    expect(html).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*>Menu<\/button>/u,
    );
    expect(html).toContain('data-open="false"');
  });
});

describe("the Sign out control of the header", () => {
  const withHost = (shell: ReactNode) =>
    renderToStaticMarkup(
      <HostProvider
        value={{
          ...scriptedReads(answerFrom(FIXTURE_NODE)).host,
          skewed: false,
        }}
      >
        {shell}
      </HostProvider>,
    );

  it("shows in the header when the host gives a sign-out", () => {
    const html = withHost(<AppShell signOut={() => Promise.resolve()} />);
    expect(html).toMatch(
      /<header[^>]*>.*<button type="button">Sign out<\/button><\/header>/u,
    );
  });

  it("shows nothing when the host has none to give", () => {
    expect(withHost(<AppShell />)).not.toContain("Sign out");
  });
});

describe("a Node that refuses this page's protocol version", () => {
  it("replaces the screen with a Reload to update state and its action", () => {
    const html = shell(true);
    expect(html).toContain("Reload to update");
    expect(html).toMatch(/<button[^>]*>Reload now<\/button>/u);
    expect(html).not.toContain("<h1>Agents</h1>");
    expect(html).not.toContain("Loading");
  });
});

describe("the screen an address names", () => {
  it.each([
    ["?screen=routines", "routines"],
    ["?screen=interactions", "interactions"],
    ["?screen=agents", "agents"],
    ["?screen=unknown", "agents"],
    ["", "agents"],
  ])("reads %j as %s", (search, screen) => {
    expect(screenOf(search)).toBe(screen);
  });
});
