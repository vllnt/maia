import {
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  codeOfPaste,
  endSession,
  PANEL_SESSION_STORAGE_KEY,
  readSession,
  redeemCode,
  type SessionPlatform,
  type SignInPlatform,
  startSession,
} from "./index.js";

const ORIGIN = "http://127.0.0.1:41000";
const CODE = Buffer.alloc(32, 7).toString("base64url");
const SESSION = Buffer.alloc(32, 9).toString("base64url");

/** What `Storage` answers for a missing key. */
const NONE = JSON.parse("null") as null;

/** A `Storage` over a map, as one origin's session storage. */
const memoryStorage = (entries: Record<string, string> = {}): Storage => {
  const values = new Map(Object.entries(entries));
  return {
    clear: () => {
      values.clear();
    },
    getItem: (key) => values.get(key) ?? NONE,
    key: (index) => [...values.keys()][index] ?? NONE,
    get length() {
      return values.size;
    },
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
  storage: Storage = memoryStorage(),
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

describe("the panel sign-in", () => {
  it("strips the code from the address before it redeems it once, then keeps the session value", async () => {
    const { platform, seen, storage } = page(`#code=${CODE}`, 200);
    expect(await Effect.runPromise(startSession(platform))).toBe("signed-in");
    expect(seen).toEqual([
      { detail: "/panel/", event: "address" },
      {
        detail: `POST ${ORIGIN}${NODE_API_PANEL_SESSION_PATH} {"code":"${CODE}"}`,
        event: "fetch",
      },
    ]);
    expect(readSession(storage)).toEqual(Option.some(SESSION));
  });

  it("reports a refused code and forgets any older session value", async () => {
    const { platform, storage } = page(
      `#code=${CODE}`,
      401,
      memoryStorage({ [PANEL_SESSION_STORAGE_KEY]: "old" }),
    );
    expect(await Effect.runPromise(startSession(platform))).toBe("refused");
    expect(readSession(storage)).toEqual(Option.none());
  });

  it("keeps a stored session on a reload and asks the Node nothing", async () => {
    const { platform, seen } = page(
      "",
      200,
      memoryStorage({ [PANEL_SESSION_STORAGE_KEY]: SESSION }),
    );
    expect(await Effect.runPromise(startSession(platform))).toBe("signed-in");
    expect(seen).toEqual([]);
  });

  it("is signed out with no code and no stored session", async () => {
    const { platform } = page("", 200);
    expect(await Effect.runPromise(startSession(platform))).toBe("signed-out");
  });

  it("redeems a code given to it and keeps the session value, with no address change", async () => {
    const { platform, seen, storage } = page("", 200);
    expect(await Effect.runPromise(redeemCode(platform, CODE))).toBe(
      "signed-in",
    );
    expect(seen.map(({ event }) => event)).toEqual(["fetch"]);
    expect(readSession(storage)).toEqual(Option.some(SESSION));
  });

  it("reads storage that throws as empty", () => {
    const blocked = memoryStorage();
    blocked.getItem = () => {
      throw new Error("blocked");
    };
    expect(readSession(blocked)).toEqual(Option.none());
  });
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

describe("the panel sign-out", () => {
  it("asks the Node to end the session with the cookie and the session header, then forgets the value", async () => {
    const { platform, sent, storage } = signedInPage(() =>
      Promise.resolve(Response.json({ signedOut: true })),
    );
    await Effect.runPromise(endSession(platform));
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe("DELETE");
    expect(request?.url).toBe(`${ORIGIN}${NODE_API_PANEL_SESSION_PATH}`);
    expect(request?.init.credentials).toBe("same-origin");
    expect(request?.headers.get(NODE_API_PANEL_SESSION_HEADER)).toBe(SESSION);
    expect(request?.headers.has("authorization")).toBe(false);
    expect(readSession(storage)).toEqual(Option.none());
  });

  it.each([
    ["is offline", () => Promise.reject(new Error("offline"))],
    ["fails", () => Promise.resolve(Response.json({}, { status: 503 }))],
  ])(
    "forgets the value when the Node %s, and does not fail",
    async (_case, answer) => {
      const { platform, sent, storage } = signedInPage(answer);
      await Effect.runPromise(endSession(platform));
      expect(sent).toHaveLength(1);
      expect(readSession(storage)).toEqual(Option.none());
    },
  );

  it("forgets the value at once, then gives the Node 30 seconds to answer and aborts the request", async () => {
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
        const fiber = yield* Effect.forkChild(
          endSession({ ...platform, fetch }),
        );
        yield* Effect.yieldNow;
        yield* TestClock.adjust("29 seconds");
        expect(fiber.pollUnsafe()).toBeUndefined();
        // A reload while the Node is slow finds no session value.
        expect(readSession(storage)).toEqual(Option.none());
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(aborted).toBe(true);
    expect(readSession(storage)).toEqual(Option.none());
  });
});

describe("the code a person pastes", () => {
  it.each([
    ["the bare code", CODE],
    ["the bare code with spaces around it", `  ${CODE}\n`],
    ["the printed link", `${ORIGIN}/panel/#code=${CODE}`],
    ["the link with spaces around it", `\t${ORIGIN}/panel/#code=${CODE}  `],
    [
      "a link that wrapped across lines",
      `${ORIGIN}/panel/#code=${CODE.slice(0, 20)}\n${CODE.slice(20)}`,
    ],
    ["the fragment alone", `#code=${CODE}`],
  ])("reads the code from %s", (_case, pasted) => {
    expect(codeOfPaste(pasted)).toBe(CODE);
  });

  it.each([
    ["nothing", ""],
    ["spaces", "   "],
    ["a link with no fragment code", `${ORIGIN}/panel/#session=${CODE}`],
    ["a link with an empty code", `${ORIGIN}/panel/#code=`],
  ])("finds no code in %s", (_case, pasted) => {
    expect(codeOfPaste(pasted)).toBeUndefined();
  });
});
