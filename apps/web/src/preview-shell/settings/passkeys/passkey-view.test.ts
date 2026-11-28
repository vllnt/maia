import { describe, expect, it } from "vitest";

import { hostOf, hostText, passkeyHost, passkeyRow } from "./passkey-view";

const NOW = Date.parse("2026-11-25T22:00:00Z");

describe("passkeyRow", () => {
  it("says when the passkey was made and when it last signed in", () => {
    const row = passkeyRow(
      {
        createdAt: "2026-11-12T10:20:00Z",
        lastUsedAt: "2026-11-23T22:00:00Z",
        name: "Laptop",
        passkeyId: "passkey_a",
        thisDevice: true,
      },
      NOW,
    );
    expect(row.detail).toBe(
      "Created 12 Nov 2026, 10:20 UTC · Last used 2d ago",
    );
    expect(row).toMatchObject({ name: "Laptop", thisDevice: true });
  });

  it("says a passkey that never signed in was never used", () => {
    const row = passkeyRow(
      {
        createdAt: "2026-10-30T15:10:00Z",
        name: "Backup",
        passkeyId: "passkey_b",
        thisDevice: false,
      },
      NOW,
    );
    expect(row.detail).toBe("Created 30 Oct 2026, 15:10 UTC · Never used");
  });
});

describe("hostOf and passkeyHost", () => {
  it("reads the host of an address and none of other text", () => {
    expect(hostOf("https://panel.example.test:8443/x")).toBe(
      "panel.example.test:8443",
    );
    expect(hostOf("not an address")).toBeUndefined();
    expect(hostOf("")).toBeUndefined();
  });

  it("takes the host of the Node this browser is signed in to", () => {
    expect(
      passkeyHost([
        { current: false, name: "Other", origin: "https://other.example.test" },
        { current: true, name: "Here", origin: "https://node.example.test" },
      ]),
    ).toBe("node.example.test");
    expect(passkeyHost([])).toBeUndefined();
  });
});

describe("hostText", () => {
  it("names the host a passkey is bound to", () => {
    expect(hostText("node.example.test")).toBe(
      "Passkeys work only on node.example.test",
    );
    expect(hostText()).toBe("Passkeys work only on the address of this Node");
  });
});
