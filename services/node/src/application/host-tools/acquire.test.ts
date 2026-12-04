import { HOST_AUTHORITY_DISABLED_ERROR_CODE } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { acquireGithubHost, type HostToolsInput } from "./acquire.js";

const tools = (hostAuthority?: HostToolsInput["hostAuthority"]) => ({
  environment: { ["PATH"]: "/nonexistent" },
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  maiaVersion: "0.0.0",
});

describe("host tools", () => {
  it.each([undefined, "disabled"] as const)(
    "hands the host gh reader the owner's host-authority setting (%s), off unless enabled",
    async (setting) => {
      const failure = await Effect.runPromise(
        acquireGithubHost(tools(setting)).pipe(
          Effect.flatMap((client) => Effect.flip(client.ready)),
        ),
      );
      expect(failure).toMatchObject({
        code: HOST_AUTHORITY_DISABLED_ERROR_CODE,
      });
    },
  );
});
