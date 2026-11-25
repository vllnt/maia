"use client";

import { type RefObject, useCallback, useMemo, useRef, useState } from "react";

import { Effect } from "effect";

import { listHarnesses } from "../composer";
import { type CommandState, useCommand, useResource } from "../host";
import type { ProjectSummary } from "../projects";

import { attemptFor, type Created, createSession } from "./commands";
import {
  type Attempt,
  type NewSessionDraft,
  type NewSessionForm,
  newSessionForm,
  type NewSessionRequest,
  retryCommandId,
} from "./form";

/** What the dialog renders and the calls its handlers make. */
export type NewSession = {
  /** True once the person pressed Create Session, so a missing Project shows its problem. */
  readonly attempted: boolean;
  readonly draft: NewSessionDraft;
  readonly form: NewSessionForm;
  readonly handleChange: (change: Partial<NewSessionDraft>) => void;
  readonly handleSend: () => void;
  readonly state: CommandState<Created>;
};

/** One send: the attempt to make, kept as the last one, then `session.create` under its command ID. */
const sendProgram = (
  request: NewSessionRequest,
  last: RefObject<Attempt | undefined>,
) =>
  Effect.flatMap(
    attemptFor(request, retryCommandId(last.current, request)),
    (attempt) =>
      Effect.sync(() => {
        last.current = attempt;
      }).pipe(
        Effect.andThen(createSession(attempt.request, attempt.commandId)),
      ),
  );

/** The draft and its reading; `harness.installed.list` supplies the harnesses, and a refusal or no answer leaves the selector out. */
const useForm = (projectId: string, projects: readonly ProjectSummary[]) => {
  const [draft, setDraft] = useState<NewSessionDraft>({
    harnessId: "",
    projectId,
    title: "",
  });
  const harnesses = useResource(listHarnesses, "offline");
  const form = useMemo(
    () =>
      newSessionForm(draft, {
        ...(harnesses.status === "ready" ? { harnesses: harnesses.value } : {}),
        projects,
      }),
    [draft, harnesses, projects],
  );
  const handleChange = useCallback((next: Partial<NewSessionDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
  }, []);
  return { draft, form, handleChange };
};

/**
 * The New Session dialog's state: the draft, its reading by `newSessionForm`,
 * and the `session.create` command. A send of the same request as the last
 * one reuses its command ID.
 */
export const useNewSession = ({
  onCreated,
  projectId = "",
  projects,
}: {
  readonly onCreated: (created: Created) => void;
  readonly projectId?: string;
  readonly projects: readonly ProjectSummary[];
}): NewSession => {
  const { draft, form, handleChange } = useForm(projectId, projects);
  const [attempted, setAttempted] = useState(false);
  const last = useRef<Attempt | undefined>(undefined);
  const { run, state } = useCommand<Created>();
  const { request } = form;
  const handleSend = useCallback(() => {
    setAttempted(true);
    if (request === undefined || state.status === "running") return;
    run(sendProgram(request, last), onCreated);
  }, [onCreated, request, run, state.status]);
  return { attempted, draft, form, handleChange, handleSend, state };
};
