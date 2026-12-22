import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BootPanel } from "../placeholders";
import { ViewPlaceholder } from "../placeholders";
import { CentreSkeleton, skeletonShapeOf } from "../placeholders";

import { ErrorPanel, NotFoundPanel, NotOffered, SignInPrompt } from "./states";

const ignore = () => {
  // The markup alone is under test.
};

describe("route states and placeholders", () => {
  it("says a failed read in the Node's words, with a retry", () => {
    const html = renderToStaticMarkup(
      <ErrorPanel
        line="The Node did not answer. Check that it is running."
        onRetry={ignore}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain(
      "The Node did not answer. Check that it is running.",
    );
    expect(html).toContain("Try again");
  });

  it("loads with the ASCII motion and static blocks, never a pulse", () => {
    const html = renderToStaticMarkup(<CentreSkeleton label="Loading" />);
    expect(html).toContain('aria-label="Loading"');
    expect(html).toContain("ascii-load");
    expect(html).not.toContain("animate-pulse");
  });

  it("takes the shape of the page a route names", () => {
    expect(skeletonShapeOf({ kind: "agents", workspaceId: "w" })).toBe("table");
    expect(skeletonShapeOf({ kind: "new", workspaceId: "w" })).toBe("list");
    expect(
      skeletonShapeOf({
        kind: "session",
        projectId: "p",
        sessionId: "s",
        workspaceId: "w",
      }),
    ).toBe("chat");
    const html = renderToStaticMarkup(
      <CentreSkeleton label="Loading" shape="table" />,
    );
    expect(html).toContain('data-shape="table"');
  });

  it("signs a signed-out window in, with no data", () => {
    const html = renderToStaticMarkup(<SignInPrompt />);
    expect(html).toContain('href="/preview/sign-in"');
    expect(html).toContain("Sign in to your Maia Node");
  });

  it("names what a Node that does not serve a screen would need", () => {
    const html = renderToStaticMarkup(
      <NotOffered missing="a list of the Workspace's members" ops={[]} />,
    );
    expect(html).toContain("This Node does not offer this yet.");
    expect(html).toContain("members");
    // The page around it holds the heading; a second h1 would repeat it.
    expect(html).not.toContain("<h1");
  });

  it("leads an unknown id back home", () => {
    const html = renderToStaticMarkup(<NotFoundPanel homeHref="/preview" />);
    expect(html).toContain("Nothing here");
    expect(html).toContain('href="/preview"');
  });

  it("lists a placeholder's links with their notes", () => {
    const html = renderToStaticMarkup(
      <ViewPlaceholder
        line="Every Agent."
        rows={[{ href: "/a", id: "a", note: "Workspace", title: "Scout" }]}
        title="Agents"
      />,
    );
    expect(html).toContain('href="/a"');
    expect(html).toContain("Workspace");
  });
});

describe("the boot panel of a shell that pairs", () => {
  const pairing = { onPair: ignore, pending: false };

  it("asks for the Node's address and a hidden code instead of Try again", () => {
    const html = renderToStaticMarkup(
      <BootPanel
        boot={{
          details: "On the Node's computer, run: maia node pair",
          line: "Pair first.",
          onRetry: ignore,
          pairing,
        }}
      />,
    );
    expect(html).toContain('data-testid="pair-form"');
    expect(html).toContain("Node address");
    expect(html).toContain('type="password"');
    expect(html).toContain(">Pair<");
    expect(html).not.toContain("Try again");
    expect(html).toContain("maia node pair");
  });

  it("says why the last pairing failed, and holds the button while one runs", () => {
    const failed = renderToStaticMarkup(
      <BootPanel
        boot={{
          details: "On the Node's computer, run: maia node pair",
          line: "Pair first.",
          onRetry: ignore,
          pairing: { ...pairing, failure: "The pairing code expired." },
        }}
      />,
    );
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("The pairing code expired.");
    const pending = renderToStaticMarkup(
      <BootPanel
        boot={{
          details: "On the Node's computer, run: maia node pair",
          line: "Pair first.",
          onRetry: ignore,
          pairing: { ...pairing, pending: true },
        }}
      />,
    );
    expect(pending).toContain("Pairing…");
    expect(pending).toContain("disabled");
  });
});
