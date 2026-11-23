import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SignInGate } from "./gate.js";
import { signOut } from "./sign-out.js";
import { makeSignInStatus, type SignInStatus } from "./status.js";

const ORIGIN = "http://127.0.0.1:41000";

const gate = (status: SignInStatus) =>
  renderToStaticMarkup(
    <SignInGate onSubmit={vi.fn()} status={status}>
      <p>The panel</p>
    </SignInGate>,
  );

describe("signing out of the panel", () => {
  it.each([
    [
      "the Node ends the session",
      () => Promise.resolve(Response.json({ signedOut: true })),
    ],
    ["the Node is offline", () => Promise.reject(new Error("offline"))],
    [
      "the Node fails",
      () => Promise.resolve(Response.json({}, { status: 503 })),
    ],
  ])(
    "leaves the page asking to sign in again when %s",
    async (_case, answer) => {
      const status = makeSignInStatus();
      status.set("signed-in");
      expect(gate(status)).toBe("<p>The panel</p>");
      await Effect.runPromise(
        signOut(status, { fetch: answer, location: { origin: ORIGIN } }),
      );
      expect(status.current()).toBe("signed-out");
      const page = gate(status);
      expect(page).toContain("Sign in again");
      expect(page).toContain("<code>maia panel open</code>");
      expect(page).not.toContain("The panel</p>");
    },
  );
});
