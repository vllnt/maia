import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { codexLoginFromResponse } from "./codex-login.js";

const expiresAt = "2026-10-01T12:15:00.000Z";

describe("codexLoginFromResponse", () => {
  it("maps the browser and device-code starts to what the operator opens", async () => {
    await expect(
      Effect.runPromise(
        codexLoginFromResponse(
          {
            authUrl: "https://auth.openai.com/oauth/authorize?x=1",
            loginId: "login_1",
            type: "chatgpt",
          },
          expiresAt,
        ),
      ),
    ).resolves.toEqual({
      authUrl: "https://auth.openai.com/oauth/authorize?x=1",
      expiresAt,
      loginId: "login_1",
    });
    await expect(
      Effect.runPromise(
        codexLoginFromResponse(
          {
            loginId: "login_2",
            type: "chatgptDeviceCode",
            userCode: "ABCD-EFGH",
            verificationUrl: "https://auth.openai.com/codex/device",
          },
          expiresAt,
        ),
      ),
    ).resolves.toEqual({
      expiresAt,
      loginId: "login_2",
      userCode: "ABCD-EFGH",
      verificationUrl: "https://auth.openai.com/codex/device",
    });
  });

  it("refuses an API-key or malformed answer", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(codexLoginFromResponse({ type: "apiKey" }, expiresAt)),
    );
    expect(failure.code).toBe("frame_invalid");
  });
});
