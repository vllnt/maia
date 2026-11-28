import { describe, expect, it } from "vitest";

import {
  deviceListOf,
  deviceNameOf,
  identityOf,
  pairingExpiry,
  pairingOfCaller,
  sessionOf,
  SHOWN_DEVICES,
} from "./identity";

import type { InvocationContext, Pairing } from "..";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const CONTEXT: InvocationContext = {
  actorId: "actor_local_user",
  expiresAt: "2026-11-26T09:34:00Z",
  issuedAt: "2026-11-25T21:34:00Z",
  principal: { id: "client_a", kind: "client" },
};

const pairing = (overrides: Partial<Pairing>): Pairing => ({
  createdAt: "2026-11-20T10:00:00Z",
  expiresAt: "2026-11-26T09:34:00Z",
  pairingId: "pairing_1",
  role: "operator",
  state: "active",
  ...overrides,
});

describe("identityOf", () => {
  it("names the local user from the Node's actor", () => {
    expect(identityOf(CONTEXT)).toEqual({ initial: "L", label: "Local user" });
  });

  it("names the other kinds of caller by what they are", () => {
    expect(
      identityOf({
        actorId: "actor_machine",
        principal: { id: "m", kind: "machine" },
      }).label,
    ).toBe("Execution Node");
    expect(
      identityOf({
        actorId: "actor_session_1",
        principal: { id: "s", kind: "session" },
      }).label,
    ).toBe("Session credential");
    expect(
      identityOf({
        actorId: "actor_other",
        principal: { id: "c", kind: "client" },
      }).label,
    ).toBe("Client");
  });
});

describe("pairingOfCaller", () => {
  const pairings = [
    pairing({ clientId: "client_b", pairingId: "pairing_b" }),
    pairing({ clientId: "client_a", pairingId: "pairing_a" }),
    pairing({ pairingId: "pairing_pending", state: "pending" }),
  ];

  it("finds the pairing whose client is the caller", () => {
    expect(pairingOfCaller(CONTEXT, pairings)?.pairingId).toBe("pairing_a");
  });

  it("finds none when no pairing names the caller", () => {
    expect(pairingOfCaller(CONTEXT, pairings.slice(0, 1))).toBeUndefined();
    expect(pairingOfCaller(CONTEXT, [])).toBeUndefined();
  });

  it("does not match a Session credential against a client id", () => {
    expect(
      pairingOfCaller(
        { ...CONTEXT, principal: { id: "client_a", kind: "session" } },
        pairings,
      ),
    ).toBeUndefined();
  });
});

describe("pairingExpiry", () => {
  it("words each state's end", () => {
    expect(pairingExpiry(pairing({}), NOW)).toBe("Expires in 11h");
    expect(
      pairingExpiry(
        pairing({ expiresAt: "2026-11-25T22:08:00Z", state: "pending" }),
        NOW,
      ),
    ).toBe("Code expires in 8m");
    expect(
      pairingExpiry(
        pairing({ expiresAt: "2026-11-23T22:00:00Z", state: "expired" }),
        NOW,
      ),
    ).toBe("Expired 2d ago");
    expect(pairingExpiry(pairing({ state: "revoked" }), NOW)).toBe("Revoked");
  });

  it("says so when the instant is unreadable", () => {
    expect(pairingExpiry(pairing({ expiresAt: "later" }), NOW)).toBe(
      "Expiry unknown",
    );
  });
});

describe("sessionOf", () => {
  it("is active until the expiry the Node gave", () => {
    expect(sessionOf(CONTEXT, NOW)).toEqual({
      expires: "2026-11-26T09:34:00Z",
      issued: "2026-11-25T21:34:00Z",
      state: "active",
      when: "in 11h",
    });
  });

  it("is expired once the expiry has passed, and at the expiry itself", () => {
    expect(sessionOf(CONTEXT, Date.parse("2026-11-26T12:00:00Z")).state).toBe(
      "expired",
    );
    expect(sessionOf(CONTEXT, Date.parse("2026-11-26T09:34:00Z")).state).toBe(
      "expired",
    );
  });

  it("reports no expiry when the Node gave none, and invents none", () => {
    const { expiresAt: _expiresAt, ...open } = CONTEXT;
    expect(sessionOf(open, NOW)).toEqual({
      issued: "2026-11-25T21:34:00Z",
      state: "unreported",
    });
    expect(
      sessionOf({ actorId: "a", principal: CONTEXT.principal }, NOW),
    ).toEqual({
      state: "unreported",
    });
  });
});

describe("the paired devices", () => {
  // 29 browser pairings, as the capture held: each client id starts alike.
  const many = Array.from({ length: 29 }, (_, index) =>
    pairing({
      clientId: `panel_pairing_${String(index)}`,
      createdAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00Z`,
      pairingId: `pairing_${String(index)}`,
      state: index < 20 ? "expired" : "active",
    }),
  );
  const caller = many[3];

  it("shows this browser first, then the newest that can sign in, and folds the rest", () => {
    const { folded, shown } = deviceListOf(many, caller);
    expect(shown.map(({ pairingId }) => pairingId)).toEqual([
      "pairing_3",
      "pairing_28",
      "pairing_27",
      "pairing_26",
      "pairing_25",
    ]);
    expect(shown).toHaveLength(SHOWN_DEVICES);
    expect(folded).toHaveLength(29 - SHOWN_DEVICES);
    expect(folded[0]?.pairingId).toBe("pairing_24");
  });

  it("names each device apart by when it signed in, never by a cut client id", () => {
    const names = many.map((each) => deviceNameOf(each, caller));
    expect(new Set(names).size).toBe(29);
    expect(names[3]).toBe("This browser");
    expect(names[28]).toBe("Signed in 29 Nov 2026, 10:00 UTC");
    expect(names.some((name) => name.includes("panel_pairin"))).toBe(false);
    expect(deviceNameOf(pairing({ state: "pending" }))).toBe(
      "Pairing code, not used yet",
    );
  });
});
