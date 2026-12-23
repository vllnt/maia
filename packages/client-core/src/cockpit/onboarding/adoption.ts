import {
  ADOPTION_REFUSED_ERROR_CODE,
  type SessionAdoptPreviewResult,
} from "@maiaos/sdk";
import { Clock, Effect, SubscriptionRef } from "effect";

import { nextCompactId } from "../../id-generator/index.js";
import {
  type CockpitClient,
  CockpitError,
  confirmMutation,
  mutate,
} from "../client/index.js";
import {
  type ExecutorKind,
  listExecutionWorkspaces,
} from "../creation/index.js";

import type { DiscoveredRow } from "./discovery.js";
import {
  type Adoption,
  type AdoptionChoice,
  MAX_ADOPTION_BATCH,
  type OnboardingState,
  type Ref,
  shownProjects,
} from "./model.js";
import { rescan } from "./scan.js";

const refusal = (operation: string, detail: string): CockpitError =>
  new CockpitError({
    code: "precondition",
    detail,
    message: "The Node refused this request.",
    operation,
    reason: "refused",
  });

type Target = {
  readonly key: string;
  readonly projectId: string;
  readonly session: DiscoveredRow;
};

/** The listed sessions the person chose that Maia can still adopt. */
const targetsOf = (
  state: OnboardingState,
  choices: readonly AdoptionChoice[],
): readonly (Target & { readonly attestEnded: boolean })[] =>
  choices.flatMap((choice) =>
    shownProjects(state).flatMap((project) =>
      project.sessions.flatMap((session) =>
        session.key === choice.key &&
        project.registeredProjectId !== undefined &&
        (session.adoptability === "ready" ||
          (session.adoptability === "attest" && choice.attestEnded))
          ? [
              {
                attestEnded: session.adoptability === "attest",
                key: session.key,
                projectId: project.registeredProjectId,
                session,
              },
            ]
          : [],
      ),
    ),
  );

const nextStepFor = (
  state: OnboardingState,
  executor: ExecutorKind,
): string | undefined => {
  if (state.accounts.status !== "ready") return undefined;
  const account = state.accounts.value.find(
    (candidate) => candidate.executor === executor,
  );
  return account === undefined || account.hasSystemDefault
    ? undefined
    : account.systemDefaultCommand;
};

const setAdoption = (ref: Ref, next: Adoption) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    adoptions: state.adoptions.map((item) =>
      item.key === next.key ? next : item,
    ),
  }));

/** The Node refused because the vendor has no system-default Connection. */
const missingConnection = (error: CockpitError): boolean =>
  error.code === ADOPTION_REFUSED_ERROR_CODE &&
  (error.detail ?? "").includes("system-default");

const refuseAdoption = (ref: Ref, item: Adoption, error: CockpitError) =>
  Effect.flatMap(SubscriptionRef.get(ref), (state) => {
    const nextStep = missingConnection(error)
      ? nextStepFor(state, item.executor)
      : undefined;
    return setAdoption(ref, {
      ...item,
      error,
      ...(nextStep === undefined ? {} : { nextStep }),
      stage: "refused",
    });
  });

/** The ready Workspace an adopted Session runs in: the Project's main checkout. */
const adoptionWorkspace = (client: CockpitClient, projectId: string) =>
  listExecutionWorkspaces(client, projectId).pipe(
    Effect.flatMap(([workspace]) =>
      workspace === undefined
        ? Effect.fail(
            refusal(
              "session.adopt.preview",
              "The Project has no ready Workspace checkout to run the Session in.",
            ),
          )
        : Effect.succeed(workspace.id),
    ),
  );

const requestPreview = (
  client: CockpitClient,
  item: Adoption,
  workspaceId: string,
) =>
  Effect.flatMap(nextCompactId("command"), (commandId) =>
    mutate("session.adopt.preview", (options) =>
      client.previewSessionAdopt(
        {
          ...(item.attestEnded ? { attestEnded: true } : {}),
          commandId,
          executor: item.executor,
          nativeId: item.nativeId,
          workspaceId,
        },
        options,
      ),
    ),
  ).pipe(
    Effect.flatMap((outcome) =>
      "alreadyAdopted" in outcome
        ? Effect.fail(
            refusal(
              "session.adopt.preview",
              `Maia Session ${outcome.alreadyAdopted.sessionId} already adopted this session.`,
            ),
          )
        : Effect.succeed(outcome),
    ),
  );

const previewOne = (
  client: CockpitClient,
  ref: Ref,
  { item, projectId }: { readonly item: Adoption; readonly projectId: string },
) =>
  adoptionWorkspace(client, projectId).pipe(
    Effect.flatMap((workspaceId) => requestPreview(client, item, workspaceId)),
    Effect.matchEffect({
      onFailure: (error) => refuseAdoption(ref, item, error),
      onSuccess: (preview) =>
        setAdoption(ref, { ...item, preview, stage: "previewed" }),
    }),
  );

export const previewAdoptions = (
  client: CockpitClient,
  ref: Ref,
  choices: readonly AdoptionChoice[],
) =>
  Effect.gen(function* () {
    const targets = targetsOf(yield* SubscriptionRef.get(ref), choices)
      .slice(0, MAX_ADOPTION_BATCH)
      .map((target) => ({
        item: {
          attestEnded: target.attestEnded,
          executor: target.session.executor,
          key: target.key,
          nativeId: target.session.nativeId,
          stage: "previewing",
        } satisfies Adoption,
        projectId: target.projectId,
      }));
    if (targets.length === 0) return;
    yield* SubscriptionRef.update(ref, (state): OnboardingState => ({
      ...state,
      adoptions: targets.map(({ item }) => item),
    }));
    yield* Effect.forEach(
      targets,
      (target) => previewOne(client, ref, target),
      { discard: true },
    );
  });

/**
 * Where a failed confirmation leaves an adoption, and whether the batch goes
 * on. Desktop reports a declined sheet through the SDK as an uncertain
 * mutation, so an unknown outcome stops the batch like a decline; a busy
 * sheet keeps the preview for another try and stops it too.
 */
const confirmFailed = (ref: Ref, item: Adoption, error: CockpitError) => {
  if (error.reason === "sheet_busy")
    return setAdoption(ref, { ...item, error, stage: "previewed" }).pipe(
      Effect.as(false),
    );
  if (error.reason === "declined" || error.reason === "outcome_unknown")
    return setAdoption(ref, {
      ...item,
      error,
      stage: error.reason === "declined" ? "declined" : "unknown",
    }).pipe(Effect.as(false));
  return refuseAdoption(ref, item, error).pipe(Effect.as(true));
};

/** Whether the Node's preview lapsed, by the client clock, before the sheet opens. */
const lapsed = (preview: { readonly expiresAt: string }) =>
  Effect.map(
    Clock.currentTimeMillis,
    (now) => now >= Date.parse(preview.expiresAt),
  );

/** Confirms one previewed adoption; says whether the batch may go on. */
const confirmOne = (client: CockpitClient, ref: Ref, item: Adoption) => {
  const { preview } = item;
  if (preview === undefined) return Effect.succeed(true);
  return Effect.flatMap(lapsed(preview), (expired) =>
    expired
      ? setAdoption(ref, { ...item, stage: "expired" }).pipe(Effect.as(true))
      : sendConfirmation(client, ref, { ...item, preview }),
  );
};

const sendConfirmation = (
  client: CockpitClient,
  ref: Ref,
  item: Adoption & { readonly preview: SessionAdoptPreviewResult },
) => {
  const { preview } = item;
  return setAdoption(ref, { ...item, stage: "confirming" }).pipe(
    Effect.andThen(
      confirmMutation("session.adopt.confirm", (options) =>
        client.confirmSessionAdopt({ previewId: preview.previewId }, options),
      ),
    ),
    Effect.matchEffect({
      onFailure: (error) => confirmFailed(ref, item, error),
      onSuccess: (adopted) =>
        setAdoption(ref, { ...item, adopted, stage: "adopted" }).pipe(
          Effect.as(true),
        ),
    }),
  );
};

/** An adoption a confirmation can (re)send: previewed, declined or uncertain. */
export const isConfirmableAdoption = (item: Adoption): boolean =>
  item.preview !== undefined &&
  (item.stage === "previewed" ||
    item.stage === "declined" ||
    item.stage === "unknown");

/** One sheet at a time, in order, until a person declines or the outcome is uncertain. */
const confirmInOrder = (
  client: CockpitClient,
  ref: Ref,
  items: readonly Adoption[],
): Effect.Effect<void> => {
  const [first, ...rest] = items;
  return first === undefined
    ? Effect.void
    : Effect.flatMap(confirmOne(client, ref, first), (goOn) =>
        goOn ? confirmInOrder(client, ref, rest) : Effect.void,
      );
};

export const confirmAdoptions = (client: CockpitClient, ref: Ref) =>
  Effect.gen(function* () {
    const items = (yield* SubscriptionRef.get(ref)).adoptions.filter(
      isConfirmableAdoption,
    );
    if (items.length === 0) return;
    yield* confirmInOrder(client, ref, items);
    yield* rescan(client, ref);
  });
