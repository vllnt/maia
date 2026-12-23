import assert from "node:assert/strict";
import test from "node:test";

import {
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  codeOfPaste,
  endSession,
  PANEL_SESSION_STORAGE_KEY,
  readSession,
  redeemCode,
  type SessionPlatform,
  type SessionStorage,
  type SignInPlatform,
  startSession,
} from "./session.js";

const ORIGIN = "http://127.0.0.1:41000";
const CODE = Buffer.alloc(32, 7).toString("base64url");
const SESSION = Buffer.alloc(32, 9).toString("base64url");

/** What `Storage` answers for a missing key. */
const NONE = JSON.parse("null") as null;

/** A `Storage` over a map, as one origin's session storage. */
const memoryStorage = (
  entries: Record<string, string> = {},
): SessionStorage => {
  const values = new Map(Object.entries(entries));
  return {
    getItem: (key) => values.get(key) ?? NONE,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
};

type Seen = { readonly detail: string; readonly event: string };

/** A page at `hash` whose Node answers a sign-in with `status`, recording each step in order. */
const page = (
  hash: string,
  status: number,
  storage: SessionStorage = memoryStorage(),
) => {
  const seen: Seen[] = [];
  const platform: SignInPlatform = {
    fetch: (input, init) => {
      seen.push({
        detail: `${String(init?.method)} ${String(input)} ${String(init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init?.body)}`,
        event: "fetch",
      });
      return Promise.resolve(
        Response.json(
          status === 200 ? { expiresAt: "x", session: SESSION } : {},
          { status },
        ),
      );
    },
    location: { hash, origin: ORIGIN, pathname: "/panel/", search: "" },
    replaceAddress: (address) => {
      seen.push({ detail: address, event: "address" });
    },
    storage,
  };
  return { platform, seen, storage };
};

void test("the sign-in strips the code from the address before it redeems it once, then keeps the session value", async () => {
  const { platform, seen, storage } = page(`#code=${CODE}`, 200);
  assert.equal(await Effect.runPromise(startSession(platform)), "signed-in");
  assert.deepEqual(seen, [
    { detail: "/panel/", event: "address" },
    {
      detail: `POST ${ORIGIN}${NODE_API_PANEL_SESSION_PATH} {"code":"${CODE}"}`,
      event: "fetch",
    },
  ]);
  assert.deepEqual(readSession(storage), Option.some(SESSION));
});

void test("the sign-in reports a refused code and forgets any older session value", async () => {
  const { platform, storage } = page(
    `#code=${CODE}`,
    401,
    memoryStorage({ [PANEL_SESSION_STORAGE_KEY]: "old" }),
  );
  assert.equal(await Effect.runPromise(startSession(platform)), "refused");
  assert.deepEqual(readSession(storage), Option.none());
});

void test("the sign-in keeps a stored session on a reload and asks the Node nothing", async () => {
  const { platform, seen } = page(
    "",
    200,
    memoryStorage({ [PANEL_SESSION_STORAGE_KEY]: SESSION }),
  );
  assert.equal(await Effect.runPromise(startSession(platform)), "signed-in");
  assert.deepEqual(seen, []);
});

void test("the sign-in is signed out with no code and no stored session", async () => {
  const { platform } = page("", 200);
  assert.equal(await Effect.runPromise(startSession(platform)), "signed-out");
});

void test("the sign-in redeems a code given to it and keeps the session value, with no address change", async () => {
  const { platform, seen, storage } = page("", 200);
  assert.equal(
    await Effect.runPromise(redeemCode(platform, CODE)),
    "signed-in",
  );
  assert.deepEqual(
    seen.map(({ event }) => event),
    ["fetch"],
  );
  assert.deepEqual(readSession(storage), Option.some(SESSION));
});

void test("the sign-in reads storage that throws as empty", () => {
  const blocked: SessionStorage = {
    ...memoryStorage(),
    getItem: () => {
      throw new Error("blocked");
    },
  };
  assert.deepEqual(readSession(blocked), Option.none());
});

type Sent = {
  readonly headers: Headers;
  readonly init: RequestInit;
  readonly method: string;
  readonly url: string;
};

/** A signed-in page whose `fetch` answers each request with `answer` and records it. */
const signedInPage = (answer: () => Promise<Response>) => {
  const sent: Sent[] = [];
  const storage = memoryStorage({ [PANEL_SESSION_STORAGE_KEY]: SESSION });
  const platform: SessionPlatform = {
    fetch: (input, init = {}) => {
      sent.push({
        headers: new Headers(init.headers),
        init,
        method: String(init.method),
        url: String(input),
      });
      return answer();
    },
    location: { origin: ORIGIN },
    storage,
  };
  return { platform, sent, storage };
};

void test("the sign-out asks the Node to end the session with the cookie and the session header, then forgets the value", async () => {
  const { platform, sent, storage } = signedInPage(() =>
    Promise.resolve(Response.json({ signedOut: true })),
  );
  assert.equal(await Effect.runPromise(endSession(platform)), "confirmed");
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.equal(request?.method, "DELETE");
  assert.equal(request?.url, `${ORIGIN}${NODE_API_PANEL_SESSION_PATH}`);
  assert.equal(request?.init.credentials, "same-origin");
  assert.equal(request?.headers.get(NODE_API_PANEL_SESSION_HEADER), SESSION);
  assert.equal(request?.headers.has("authorization"), false);
  assert.deepEqual(readSession(storage), Option.none());
});

const FAILURES: readonly (readonly [string, () => Promise<Response>])[] = [
  ["is offline", () => Promise.reject(new Error("offline"))],
  ["fails", () => Promise.resolve(Response.json({}, { status: 503 }))],
];

FAILURES.forEach(([name, answer]) => {
  void test(`the sign-out forgets the value when the Node ${name}, and does not fail, but reports the revocation unconfirmed`, async () => {
    const { platform, sent, storage } = signedInPage(answer);
    assert.equal(await Effect.runPromise(endSession(platform)), "unconfirmed");
    assert.equal(sent.length, 1);
    assert.deepEqual(readSession(storage), Option.none());
  });
});

void test("the sign-out forgets the value at once, then gives the Node 30 seconds to answer and aborts the request", async () => {
  let aborted = false;
  const fetch: typeof globalThis.fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    });
  const { platform, storage } = signedInPage(() =>
    Promise.resolve(Response.json({})),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(endSession({ ...platform, fetch }));
      yield* Effect.yieldNow;
      yield* TestClock.adjust("29 seconds");
      assert.equal(fiber.pollUnsafe(), undefined);
      // A reload while the Node is slow finds no session value.
      assert.deepEqual(readSession(storage), Option.none());
      yield* TestClock.adjust("2 seconds");
      assert.equal(yield* Fiber.join(fiber), "unconfirmed");
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(aborted, true);
  assert.deepEqual(readSession(storage), Option.none());
});

void test("the sign-out runs its after-clear step once the value is gone, before it asks the Node", async () => {
  const order: string[] = [];
  const { platform, storage } = signedInPage(() => {
    order.push("request");
    return Promise.resolve(Response.json({ signedOut: true }));
  });
  const afterClear = Effect.sync(() => {
    order.push(
      Option.isNone(readSession(storage)) ? "after clear" : "before clear",
    );
  });
  assert.equal(
    await Effect.runPromise(endSession(platform, afterClear)),
    "confirmed",
  );
  assert.deepEqual(order, ["after clear", "request"]);
});

const READABLE: readonly (readonly [string, string])[] = [
  ["the bare code", CODE],
  ["the bare code with spaces around it", `  ${CODE}\n`],
  ["the printed link", `${ORIGIN}/panel/#code=${CODE}`],
  ["the link with spaces around it", `\t${ORIGIN}/panel/#code=${CODE}  `],
  [
    "a link that wrapped across lines",
    `${ORIGIN}/panel/#code=${CODE.slice(0, 20)}\n${CODE.slice(20)}`,
  ],
  ["the fragment alone", `#code=${CODE}`],
];

READABLE.forEach(([name, pasted]) => {
  void test(`the code a person pastes is read from ${name}`, () => {
    assert.equal(codeOfPaste(pasted), CODE);
  });
});

const CODELESS: readonly (readonly [string, string])[] = [
  ["nothing", ""],
  ["spaces", "   "],
  ["a link with no fragment code", `${ORIGIN}/panel/#session=${CODE}`],
  ["a link with an empty code", `${ORIGIN}/panel/#code=`],
];

CODELESS.forEach(([name, pasted]) => {
  void test(`the code a person pastes is not found in ${name}`, () => {
    assert.equal(codeOfPaste(pasted), undefined);
  });
});
