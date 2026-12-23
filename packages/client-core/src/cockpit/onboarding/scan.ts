import { Effect, SubscriptionRef } from "effect";

import {
  type CockpitClient,
  type CockpitError,
  read,
} from "../client/index.js";

import { projectAccounts } from "./accounts.js";
import { projectDiscovery } from "./discovery.js";
import type { OnboardingState, Pending, Ref } from "./model.js";

const SCAN_PAGE = 100;

const SCAN_SOURCES = ["claude", "codex"] as const;

const settle = <T>(
  effect: Effect.Effect<T, CockpitError>,
): Effect.Effect<Pending<T>> =>
  effect.pipe(
    Effect.match({
      onFailure: (error): Pending<T> => ({ error, status: "failed" }),
      onSuccess: (value): Pending<T> => ({ status: "ready", value }),
    }),
  );

const readAccounts = (client: CockpitClient) =>
  read("connection.list", (options) =>
    client.listConnections({ limit: 100 }, options),
  ).pipe(Effect.map((page) => projectAccounts(page.items)));

export const refreshAccounts = (client: CockpitClient, ref: Ref) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    accounts: { status: "busy" },
  })).pipe(
    Effect.andThen(settle(readAccounts(client))),
    Effect.flatMap((accounts) =>
      SubscriptionRef.update(ref, (state): OnboardingState => ({
        ...state,
        accounts,
      })),
    ),
  );

const scan = (client: CockpitClient, ref: Ref, includeContent: boolean) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    discovery: { status: "busy" },
    includeContent,
  })).pipe(
    Effect.andThen(
      settle(
        read("discovery.sessions.list", (options) =>
          client.listDiscoveredSessions(
            {
              ...(includeContent ? { includeContentFields: true } : {}),
              limit: SCAN_PAGE,
              sources: [...SCAN_SOURCES],
            },
            options,
          ),
        ).pipe(Effect.map(projectDiscovery)),
      ),
    ),
    Effect.flatMap((discovery) =>
      SubscriptionRef.update(ref, (state): OnboardingState => ({
        ...state,
        discovery,
      })),
    ),
  );

export { scan };

export const rescan = (client: CockpitClient, ref: Ref) =>
  Effect.flatMap(SubscriptionRef.get(ref), (state) =>
    scan(client, ref, state.includeContent),
  );
