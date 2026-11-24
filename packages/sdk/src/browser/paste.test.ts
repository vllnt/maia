import assert from "node:assert/strict";
import test from "node:test";

import { NODE_API_PANEL_SESSION_PATH } from "@maiaos/protocol";
import { Effect } from "effect";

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
  return { sent, states };
};

const REDEEMED: readonly (readonly [string, string])[] = [
  ["the printed link", `${ORIGIN}/panel/#code=${CODE}`],
  ["the bare code", CODE],
  ["the bare code with a newline after it", `${CODE}\n`],
];

REDEEMED.forEach(([name, pasted]) => {
  void test(`signing in with a pasted link or code redeems ${name} once at the Node`, async () => {
    const { sent, states } = await pasteInto(pasted, 200);
    assert.deepEqual(sent, [
      {
        body: `{"code":"${CODE}"}`,
        method: "POST",
        url: `${ORIGIN}${NODE_API_PANEL_SESSION_PATH}`,
      },
    ]);
    assert.deepEqual(states, ["starting", "signed-in"]);
  });
});

void test("signing in with a pasted code the Node refuses ends refused", async () => {
  const { sent, states } = await pasteInto(CODE, 401);
  assert.equal(sent.length, 1);
  assert.deepEqual(states, ["starting", "refused"]);
});

const CODELESS: readonly (readonly [string, string])[] = [
  ["nothing", ""],
  ["a link with no code", `${ORIGIN}/panel/#session=${CODE}`],
];

CODELESS.forEach(([name, pasted]) => {
  void test(`signing in with ${name} is refused without asking the Node`, async () => {
    const { sent, states } = await pasteInto(pasted, 200);
    assert.deepEqual(sent, []);
    assert.deepEqual(states, ["starting", "refused"]);
  });
});
