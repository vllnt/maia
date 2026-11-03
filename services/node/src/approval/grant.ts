import type { DatabaseSync } from "node:sqlite";

import type { ApprovalRespondParameters } from "@maiaos/protocol";
import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";
import { Config, ConfigProvider, Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { sessionProjectGuard } from "../session-guard/index.js";

import type { ApprovalAuthorization } from "./respond.js";

/**
 * Receipts and events of a coordinator's answer name the operator whose
 * bearer it holds, marked as the coordinator. All coordinators share that
 * bearer, so there is no finer identity (D-199).
 */
export const COORDINATOR_APPROVAL_ACTOR = "coordinator:actor_local_user";

/** `off` turns every approval grant off for this Node run (D-199). */
export const HEADLESS_APPROVALS_VARIABLE = "MAIA_NODE_HEADLESS_APPROVALS";

export type HeadlessApprovals = "off" | "on";

/**
 * The mode a Node starts with. An absent setting or the value `on` turns
 * grants on; any other value, an empty one included, or an unreadable
 * setting turns them off.
 */
export const readHeadlessApprovals = (
  environment?: Readonly<Record<string, string>>,
): Effect.Effect<HeadlessApprovals> =>
  Config.String(HEADLESS_APPROVALS_VARIABLE).pipe(
    Config.withDefault("on"),
    Effect.map((value): HeadlessApprovals => (value === "on" ? "on" : "off")),
    Effect.orElseSucceed((): HeadlessApprovals => "off"),
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          ...(environment === undefined ? {} : { env: environment }),
          preserveEmptyStrings: true,
        }),
      ),
    ),
  );

/** One refusal for every cause, so a probe learns nothing about approvals, Projects or grants. */
const notGranted = () =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    "This coordinator is not granted that answer on this approval; a person grants it with maia project guard set, and a person can answer from the CLI at a terminal or from Desktop.",
  );

/**
 * What a coordinator's answer needs of its Project's grant: `answer` takes a
 * question's answer, `decide` also approves and denies. The protocol checks
 * (digest, expiry, replay, decision kind) still run in the respond handler.
 */
const grantAdmits = (
  level: "answer" | "decide" | "none",
  approvalKind: string,
  decision: ApprovalRespondParameters["decision"],
): boolean =>
  level === "decide" ||
  (level === "answer" && approvalKind === "question" && decision === "answer");

/** A host-authority Session's requests are a person's to answer; an unreadable Session counts as one (D-198). */
const isHostSession = (database: DatabaseSync, sessionId: string): boolean => {
  try {
    const row = database
      .prepare(
        "SELECT host_authority AS host FROM sessions WHERE session_id = ?",
      )
      .get(sessionId);
    return row?.host !== 0;
  } catch {
    return true;
  }
};

/**
 * Admits a coordinator's answer when the kill switch is on and the guard of
 * the Project of the approval's Session grants the decision. It never admits
 * a host-authority Session's approval, which a person answers (D-198). It reads the
 * current guard, so a revocation committed before the answer refuses it, and
 * returns the revision it relied on for the receipt. An unknown approval or
 * Session refuses like a missing grant.
 */
export const coordinatorAuthorization =
  (
    mode: HeadlessApprovals,
    parameters: ApprovalRespondParameters,
  ): ApprovalAuthorization =>
  (database, approval) => {
    if (mode === "off" || approval === undefined) throw notGranted();
    if (isHostSession(database, approval.sessionId)) throw notGranted();
    const guard = (() => {
      try {
        return sessionProjectGuard(database, approval.sessionId);
      } catch {
        throw notGranted();
      }
    })();
    if (
      !grantAdmits(
        guard.approvalGrants.coordinator,
        approval.kind,
        parameters.decision,
      )
    )
      throw notGranted();
    return guard.revision;
  };
