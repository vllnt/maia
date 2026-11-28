import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SignInNotice } from "./gate";
import { noticeText, type Unsigned } from "./notice";
import { returnPathOf } from "./return";

const ignore = () => {
  // The markup alone is under test: nothing submits.
};

const render = (state: Unsigned) =>
  renderToStaticMarkup(<SignInNotice onSubmit={ignore} state={state} />);

describe("the words of the sign-in notice", () => {
  it.each(["refused", "signed-out"] as const)(
    "asks a %s page to sign in again and takes a link",
    (state) => {
      const text = noticeText(state);
      expect(text.heading).toBe("Sign in again");
      expect(text.takesLink).toBe(true);
    },
  );

  it("flags only a refused link as an alert", () => {
    expect(noticeText("refused").refused).toBe(true);
    expect(noticeText("signed-out").refused).toBe(false);
    expect(noticeText("starting").refused).toBe(false);
  });

  it("never leaves a blank page while the page signs in, and takes no second link then", () => {
    const text = noticeText("starting");
    expect(text.reason).toContain("Signing in to this Node");
    expect(text.takesLink).toBe(false);
  });
});

describe("the sign-in notice", () => {
  it.each(["refused", "signed-out"] as const)(
    "shows a %s page one field for the link maia panel open printed",
    (state) => {
      const page = render(state);
      expect(page).toContain("Sign in again");
      expect(page).toContain("maia panel open</code>");
      expect(page).toContain("Sign-in link or code</label>");
      expect(page.match(/<input /gu)).toHaveLength(1);
      expect(page).toContain(">Sign in</button>");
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

  it("takes no field while it signs in", () => {
    const page = render("starting");
    expect(page).toContain("Signing in to this Node");
    expect(page).not.toContain("<input");
  });
});

describe("the way back after signing in", () => {
  it.each(["/", "/sessions?project=one", "/preview/settings/machines"])(
    "leads to %s, a path on this origin",
    (to) => {
      expect(returnPathOf(to)).toBe(to);
    },
  );

  it.each([
    "//other.example/path",
    "/\\other.example",
    "/path\\to",
    // A browser drops every tab and newline before it parses, so each reads as `//other.example`.
    "/\t/other.example",
    "/\n/other.example",
    "/\r/other.example",
    "https://other.example/",
    "javascript:alert(1)",
    "sessions",
    "",
  ])("leads to the root instead of %j, which could leave this origin", (to) => {
    expect(returnPathOf(to)).toBe("/");
  });
});
