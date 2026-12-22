import type { NodeSettings } from "@maiaos/sdk/config";
import { Effect } from "effect";

import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";

export type AdmissionCaps = {
  readonly defaultAccountSessions: number;
  readonly maximumActiveSessions: number;
};

const capsOf = (settings: NodeSettings): AdmissionCaps => ({
  defaultAccountSessions: settings.defaultAccountSessions,
  maximumActiveSessions: settings.maxActiveSessions,
});

export const defaultAdmissionCaps = capsOf(defaultNodeSettings);

/** Read once at database acquisition; live and durable admission share it. */
export const readAdmissionCaps = Effect.map(CurrentNodeSettings, capsOf);
