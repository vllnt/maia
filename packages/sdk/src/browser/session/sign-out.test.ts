import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { signOut } from "./sign-out.js";
import { makeSignInStatus } from "./status.js";

const ORIGIN = "http://127.0.0.1:41000";

const ANSWERS: readonly (readonly [
  string,
  () => Promise<Response>,
  "confirmed" | "unconfirmed",
])[] = [
  [
    "the Node ends the session",
    () => Promise.resolve(Response.json({ signedOut: true })),
    "confirmed",
  ],
  [
    "the Node is offline",
    () => Promise.reject(new Error("offline")),
    "unconfirmed",
  ],
  [
    "the Node fails",
    () => Promise.resolve(Response.json({}, { status: 503 })),
    "unconfirmed",
  ],
];

ANSWERS.forEach(([name, answer, revocation]) => {
  void test(`signing out leaves the page signed out when ${name}, and says the revocation is ${revocation}`, async () => {
    const status = makeSignInStatus();
    status.set("signed-in");
    const outcome = await Effect.runPromise(
      signOut(status, { fetch: answer, location: { origin: ORIGIN } }),
    );
    assert.equal(status.current(), "signed-out");
    assert.equal(outcome, revocation);
  });
});

void test("signing out still ends the session and leaves the page signed out when the after-clear step dies", async () => {
  const status = makeSignInStatus();
  status.set("signed-in");
  let requests = 0;
  const fetch = () => {
    requests += 1;
    return Promise.resolve(Response.json({ signedOut: true }));
  };
  const outcome = await Effect.runPromise(
    signOut(
      status,
      { fetch, location: { origin: ORIGIN } },
      Effect.die(new Error("the other tabs' channel broke")),
    ),
  );
  assert.equal(status.current(), "signed-out");
  assert.equal(outcome, "confirmed");
  assert.equal(requests, 1);
});
