import { makeSignInStatus, type SignInState } from "@maiaos/sdk/browser/effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SignInGate } from "./gate.js";

const render = (state: SignInState) => {
  const status = makeSignInStatus();
  status.set(state);
  return renderToStaticMarkup(
    <SignInGate onSubmit={vi.fn()} status={status}>
      <p>The panel</p>
    </SignInGate>,
  );
};

describe("the sign-in gate", () => {
  it("renders the panel once signed in", () => {
    expect(render("signed-in")).toBe("<p>The panel</p>");
  });

  it.each(["refused", "signed-out"] as const)(
    "asks a %s page to sign in again, with one field for the link maia panel open printed",
    (state) => {
      const page = render(state);
      expect(page).toContain("Sign in again");
      expect(page).toContain("<code>maia panel open</code>");
      expect(page).toContain("Sign-in link or code</label>");
      expect(page.match(/<input /gu)).toHaveLength(1);
      expect(page).toContain('<button type="submit">Sign in</button>');
      expect(page).not.toContain("The panel</p>");
    },
  );

  it("says inline why a link was refused, and marks the field invalid", () => {
    const page = render("refused");
    const [, id] = /<p id="([^"]+)" role="alert">The Node did not accept/u.exec(
      page,
    ) ?? [undefined, undefined];
    expect(id).toBeDefined();
    expect(page).toContain(`aria-describedby="${String(id)}"`);
    expect(page).toContain('aria-invalid="true"');
  });

  it("shows no error before any link was refused", () => {
    const page = render("signed-out");
    expect(page).not.toContain('role="alert"');
    expect(page).not.toContain("aria-invalid");
  });

  it("says when the Node did not confirm it ended the session that signed out", () => {
    const status = makeSignInStatus();
    status.set("signed-out");
    const page = (unconfirmed: boolean) =>
      renderToStaticMarkup(
        <SignInGate
          onSubmit={vi.fn()}
          status={status}
          unconfirmedSignOut={{
            current: () => unconfirmed,
            subscribe: () => vi.fn(),
          }}
        >
          <p>The panel</p>
        </SignInGate>,
      );
    expect(page(true)).toMatch(
      /role="status"[^>]*>[^<]*Revocation unconfirmed/u,
    );
    expect(page(false)).not.toContain("Revocation unconfirmed");
  });

  it("never renders a blank page while it signs in, and takes no second link then", () => {
    const page = render("starting");
    expect(page).toContain("Signing in to this Node");
    expect(page).not.toContain("<input");
  });
});
