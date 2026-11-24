import { afterEach, describe, expect, it, vi } from "vitest";

/** The config as `next build` reads it with the variables of the moment. */
const loadConfig = async () => {
  vi.resetModules();
  const loaded = await import("../next.config.ts");
  return loaded.default;
};

describe("the build identifier", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the release commit when the build names one", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "0123456789abcdef");
    const config = await loadConfig();
    expect(await config.generateBuildId?.()).toBe("0123456789abcdef");
  });

  it("is left to Next when the commit is empty", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "");
    const config = await loadConfig();
    expect(config.generateBuildId).toBeUndefined();
  });

  it("is left to Next when no commit is named", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "");
    Reflect.deleteProperty(process.env, "MAIA_SOURCE_REVISION");
    const config = await loadConfig();
    expect(config.generateBuildId).toBeUndefined();
  });
});
