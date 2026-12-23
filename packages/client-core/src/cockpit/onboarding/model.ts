import type {
  SessionAdoptConfirmResult,
  SessionAdoptPreviewResult,
} from "@maiaos/sdk";
import type { Effect, Stream, SubscriptionRef } from "effect";

import type { CockpitError } from "../client/index.js";
import type { ExecutorKind } from "../creation/index.js";

import type { CliDetection, VendorAccount } from "./accounts.js";
import type { DiscoveryView } from "./discovery.js";

/** One step's answer: not asked, in flight, answered or failed. */
export type Pending<T> =
  | { readonly error: CockpitError; readonly status: "failed" }
  | { readonly status: "busy" }
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly value: T };

/**
 * One repository on its way to a Project. `unknown` means the Node may have
 * registered it; registering it again reuses the same command ID.
 */
export type Registration = {
  readonly commandId: string;
  readonly error?: CockpitError;
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly projectId?: string;
  readonly receiptId?: string;
  readonly stage: "failed" | "registered" | "sending" | "unknown";
};

/**
 * One native session on its way to a Maia Session. `unknown` means the
 * confirmation may have committed; confirming again replays its receipt.
 * `expired` means the Node preview lapsed before confirmation; preview again.
 */
export type Adoption = {
  readonly adopted?: SessionAdoptConfirmResult;
  readonly attestEnded: boolean;
  readonly error?: CockpitError;
  readonly executor: ExecutorKind;
  readonly key: string;
  readonly nativeId: string;
  /** A CLI command that fixes the refusal, if Maia knows one. */
  readonly nextStep?: string;
  readonly preview?: SessionAdoptPreviewResult;
  readonly stage:
    | "adopted"
    | "confirming"
    | "declined"
    | "expired"
    | "previewed"
    | "previewing"
    | "refused"
    | "unknown";
};

export type OnboardingState = {
  readonly accounts: Pending<readonly VendorAccount[]>;
  readonly adoptions: readonly Adoption[];
  /** A gated step runs; another one asked for now does nothing. */
  readonly busy: boolean;
  readonly cliDetection: CliDetection;
  readonly discovery: Pending<DiscoveryView>;
  readonly includeContent: boolean;
  readonly registrations: readonly Registration[];
};

/** One adoption batch: each confirmation opens its own native sheet. */
export const MAX_ADOPTION_BATCH = 16;

/** Repositories registered as Projects in one step. */
export const MAX_REGISTRATION_BATCH = 16;

export type AdoptionChoice = {
  readonly attestEnded: boolean;
  readonly key: string;
};

/**
 * One gate guards each step but the account read: it answers `true` when it ran,
 * `false` when another step held the gate and nothing happened.
 */
export type Onboarding = {
  readonly changes: Stream.Stream<OnboardingState>;
  /**
   * Confirms every previewed (or unknown) adoption, one sheet each. A
   * decline or an unknown outcome stops the rest; confirming again resends
   * the same preview IDs, which the Node answers once.
   */
  readonly confirmAdoptions: Effect.Effect<boolean>;
  readonly current: Effect.Effect<OnboardingState>;
  /** Previews adopting the chosen sessions; nothing changes on the Node. */
  readonly previewAdoptions: (
    choices: readonly AdoptionChoice[],
  ) => Effect.Effect<boolean>;
  readonly refreshAccounts: Effect.Effect<void>;
  /** Registers the chosen repositories as Projects, then scans again. */
  readonly register: (keys: readonly string[]) => Effect.Effect<boolean>;
  /** Lists native sessions; titles come back when `includeContent` is true. */
  readonly scan: (includeContent: boolean) => Effect.Effect<boolean>;
};

export type Ref = SubscriptionRef.SubscriptionRef<OnboardingState>;

export const initialState: OnboardingState = {
  accounts: { status: "idle" },
  adoptions: [],
  busy: false,
  cliDetection: { status: "not-on-this-node" },
  discovery: { status: "idle" },
  includeContent: false,
  registrations: [],
};

export const shownProjects = (state: OnboardingState) =>
  state.discovery.status === "ready" ? state.discovery.value.projects : [];
