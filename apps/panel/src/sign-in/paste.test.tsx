import { NODE_API_PANEL_SESSION_PATH } from "@maiaos/protocol";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SignInGate } from "./gate.js";
import { signInWithPaste } from "./paste.js";
import { makeSignInStatus, type SignInState } from "./status.js";

const ORIGIN = "http://127.0.0.1:41000";
const CODE = Buffer.alloc(32, 7).toString("base64url");
const SESSION = Buffer.alloc(32, 9).toString("base64url");

type Sent = {
  readonly body: string;
  readonly method: string;
  readonly url: string;
};

/** A page whose Node answers a sign-in with `status`; it records each request and each state the page passes through. */
const pasteInto = async (pasted: string, status: number) => {
  const sent: Sent[] = [];
  const page = makeSignInStatus();
  // The form shows on a page that has no session.
  page.set("signed-out");
  const states: SignInState[] = [];
  page.subscribe(() => {
    states.push(page.current());
  });
  await Effect.runPromise(
    signInWithPaste(
      page,
      {
        fetch: (input, init) => {
          sent.push({
            body:
              init?.body instanceof Uint8Array
                ? new TextDecoder().decode(init.body)
                : String(init?.body),
            method: String(init?.method),
            url: String(input),
          });
          return Promise.resolve(
            Response.json(status === 200 ? { session: SESSION } : {}, {
              status,
            }),
          );
        },
        location: { origin: ORIGIN },
      },
      pasted,
    ),
  );
  const gate = renderToStaticMarkup(
    <SignInGate onSubmit={vi.fn()} status={page}>
      <p>The panel</p>
    </SignInGate>,
  );
  return { gate, sent, states };
};

describe("signing in with a pasted link or code", () => {
  it.each([
    ["the printed link", `${ORIGIN}/panel/#code=${CODE}`],
    ["the bare code", CODE],
    ["the bare code with a newline after it", `${CODE}\n`],
  ])(
    "redeems %s once at the Node and shows the panel",
    async (_case, pasted) => {
      const { gate, sent, states } = await pasteInto(pasted, 200);
      expect(sent).toEqual([
        {
          body: `{"code":"${CODE}"}`,
          method: "POST",
          url: `${ORIGIN}${NODE_API_PANEL_SESSION_PATH}`,
        },
      ]);
      expect(states).toEqual(["starting", "signed-in"]);
      expect(gate).toBe("<p>The panel</p>");
    },
  );

  it("shows the refusal inline and keeps the form when the Node refuses the code", async () => {
    const { gate, sent, states } = await pasteInto(CODE, 401);
    expect(sent).toHaveLength(1);
    expect(states).toEqual(["starting", "refused"]);
    expect(gate).toContain('role="alert">The Node did not accept this');
    expect(gate).toContain("Sign-in link or code</label>");
    expect(gate).not.toContain("The panel</p>");
  });

  it.each([
    ["nothing", ""],
    ["a link with no code", `${ORIGIN}/panel/#session=${CODE}`],
  ])("refuses %s without asking the Node", async (_case, pasted) => {
    const { gate, sent, states } = await pasteInto(pasted, 200);
    expect(sent).toEqual([]);
    expect(states).toEqual(["starting", "refused"]);
    expect(gate).toContain('role="alert"');
  });
});
