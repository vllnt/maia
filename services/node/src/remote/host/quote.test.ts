import { describe, expect, it } from "vitest";

import {
  MAIA_VERSION_PATTERN,
  PROFILE_PATTERN,
  RELEASE_ID_PATTERN,
  RUNTIME_ID_PATTERN,
  SSH_HOST_PATTERN,
} from "./quote.js";

describe("remote target patterns", () => {
  it("never lets a host or profile become an option or a path", () => {
    expect(SSH_HOST_PATTERN.test("vps-master")).toBe(true);
    expect(SSH_HOST_PATTERN.test("ubuntu@192.0.2.10")).toBe(true);
    expect(SSH_HOST_PATTERN.test("-oProxyCommand=sh")).toBe(false);
    expect(SSH_HOST_PATTERN.test("host;id")).toBe(false);
    expect(PROFILE_PATTERN.test("dev-s10")).toBe(true);
    expect(PROFILE_PATTERN.test("../x")).toBe(false);
  });
});

describe("release and runtime IDs", () => {
  it.each([
    "0.0.0-0123456789ab",
    "0.1.0-canary.2-0123456789ab",
    "0.1.0-nightly.20261023.1-0123456789ab",
  ])("accepts the release ID %s Maia generates", (id) => {
    expect(RELEASE_ID_PATTERN.test(id)).toBe(true);
  });

  it.each([
    "sk-live-SECRET",
    "0.1.0-sk-live-SECRET-0123456789ab",
    "0.1.0-SECRET.1-0123456789ab",
    "0.1.0-canary.SECRET-0123456789ab",
    "0.1.0-canary.2.3-0123456789ab",
    "0.1.0-nightly.1.1-0123456789ab",
    "0.1.0-nightly.20261023-0123456789ab",
    "0.1.0-canary.44938d4.manual.1-0123456789ab",
    "0.1.0-0123456789",
    "0.1.0-canary.2-0123456789AB",
    "0.1.0-canary.2",
    "../0.1.0-0123456789ab",
  ])("refuses the release ID %s", (id) => {
    expect(RELEASE_ID_PATTERN.test(id)).toBe(false);
  });

  it("accepts the runtime ID Maia generates and nothing else", () => {
    expect(RUNTIME_ID_PATTERN.test("node-0123456789ab")).toBe(true);
    expect(RUNTIME_ID_PATTERN.test("sk-live-SECRET")).toBe(false);
    expect(RUNTIME_ID_PATTERN.test("node-0123456789abc")).toBe(false);
    expect(RUNTIME_ID_PATTERN.test("0.1.0-0123456789ab")).toBe(false);
  });

  it("accepts the versions Maia releases and nothing else", () => {
    expect(MAIA_VERSION_PATTERN.test("0.0.0")).toBe(true);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-canary.2")).toBe(true);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-nightly.20261023.1")).toBe(true);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-nightly.20261023.14")).toBe(true);
    expect(MAIA_VERSION_PATTERN.test("sk-live-SECRET")).toBe(false);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-sk-live-SECRET")).toBe(false);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-SECRET.1")).toBe(false);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-nightly.1.1")).toBe(false);
    expect(MAIA_VERSION_PATTERN.test("0.1.0-canary.44938d4.manual.1")).toBe(
      false,
    );
    expect(MAIA_VERSION_PATTERN.test("0.1.0-0123456789ab")).toBe(false);
  });
});
