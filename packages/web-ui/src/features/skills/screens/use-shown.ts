import { useEffect, useState } from "react";

import type { SkillsSyncShowResult } from "@maiaos/sdk";
import { Effect } from "effect";

import { launchEffect, useHost } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";
import { showRead } from "../drift/index.js";

type Answer = {
  readonly loaded: Loaded<SkillsSyncShowResult>;
  readonly round: string;
};

const LOADING: Loaded<SkillsSyncShowResult> = { status: "loading" };

/**
 * One Workspace's pin as the Node answered the read of `round`. A new round
 * starts a new read and shows `loading` from that render until it answers, so
 * a list read before a restore never shows after it. Keep the Workspace fixed
 * per mount: a different Workspace is a different component.
 */
export const useShown = (
  workspace: string,
  round: string,
): Loaded<SkillsSyncShowResult> => {
  const { client } = useHost();
  const [answer, setAnswer] = useState<Answer>();
  useEffect(
    () =>
      launchEffect(
        showRead(client, workspace).pipe(
          Effect.match({
            onFailure: (status): Loaded<SkillsSyncShowResult> => ({ status }),
            onSuccess: (value): Loaded<SkillsSyncShowResult> => ({
              status: "ready",
              value,
            }),
          }),
          Effect.flatMap((loaded) =>
            Effect.sync(() => {
              setAnswer({ loaded, round });
            }),
          ),
        ),
      ),
    [client, round, workspace],
  );
  return answer?.round === round ? answer.loaded : LOADING;
};
