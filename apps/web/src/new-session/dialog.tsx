"use client";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  NativeSelect,
  Spinner,
  Textarea,
} from "@vllnt/ui";
import Link from "next/link";
import type { KeyboardEvent } from "react";

import type { HarnessOption } from "../composer";
import { EMPTY_GOAL, GoalFields } from "../goal";
import { sessionHref } from "../navigation";
import type { ProjectSummary } from "../projects";

import {
  type NewSessionDraft,
  type NewSessionForm,
  type RunState,
  type StartedSession,
  type StartFailure,
  STEP_TEXT,
} from "./form";
import { useNewSession } from "./use-new-session";

/** Where the dialog opened from: the button that gets focus back, and the Project a row's "+" preselects. */
export type Opening = {
  readonly projectId?: string;
  readonly trigger: HTMLElement | null;
};

/** The Node picks the executor when the person picks none. */
export const NODE_DEFAULT = "Node default";

/**
 * Gives focus back to the button that opened the dialog, in place of the
 * library's default, which looks for a `DialogTrigger` this dialog has none of.
 */
export const returnFocusTo =
  (trigger: HTMLElement | null) =>
  (event: { readonly preventDefault: () => void }) => {
    event.preventDefault();
    trigger?.focus();
  };

type Change = (change: Partial<NewSessionDraft>) => void;

const ProjectField = ({
  held,
  onChange,
  problem,
  projectId,
  projects,
}: {
  readonly held: boolean;
  readonly onChange: Change;
  readonly problem?: string;
  readonly projectId: string;
  readonly projects: readonly ProjectSummary[];
}) => (
  <Field invalid={problem !== undefined}>
    <FieldLabel>Project</FieldLabel>
    <FieldControl>
      <NativeSelect
        disabled={held}
        onChange={(event) => {
          onChange({ projectId: event.target.value });
        }}
        required
        value={projectId}
      >
        <option disabled value="">
          Choose a Project
        </option>
        {projects.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </NativeSelect>
    </FieldControl>
    <FieldError>{problem}</FieldError>
  </Field>
);

const TitleField = ({
  held,
  onChange,
  problem,
  title,
}: {
  readonly held: boolean;
  readonly onChange: Change;
  readonly problem?: string;
  readonly title: string;
}) => (
  <Field invalid={problem !== undefined}>
    <FieldLabel>Title</FieldLabel>
    <FieldControl>
      <Input
        autoComplete="off"
        disabled={held}
        onChange={(event) => {
          onChange({ title: event.target.value });
        }}
        value={title}
      />
    </FieldControl>
    <FieldDescription>
      Optional. Without one, the Session takes the first line of its first turn.
    </FieldDescription>
    <FieldError>{problem}</FieldError>
  </Field>
);

const HarnessField = ({
  harnesses,
  harnessId,
  held,
  onChange,
}: {
  readonly harnesses: readonly HarnessOption[];
  readonly harnessId: string;
  readonly held: boolean;
  readonly onChange: Change;
}) => (
  <Field>
    <FieldLabel>Harness</FieldLabel>
    <FieldControl>
      <NativeSelect
        disabled={held}
        onChange={(event) => {
          onChange({ harnessId: event.target.value });
        }}
        value={harnessId}
      >
        <option value="">{NODE_DEFAULT}</option>
        {harnesses.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </NativeSelect>
    </FieldControl>
  </Field>
);

const MessageField = ({
  held,
  message,
  onChange,
  onSend,
  problem,
}: {
  readonly held: boolean;
  readonly message: string;
  readonly onChange: Change;
  readonly onSend: () => void;
  readonly problem?: string;
}) => (
  <Field invalid={problem !== undefined}>
    <FieldLabel>First message</FieldLabel>
    <FieldControl>
      <Textarea
        className="min-h-20 resize-y font-mono text-xs"
        disabled={held}
        onChange={(event) => {
          onChange({ message: event.target.value });
        }}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSend();
          }
        }}
        required
        rows={3}
        value={message}
      />
    </FieldControl>
    <FieldDescription>
      The Session starts and takes this as its first turn.
    </FieldDescription>
    <FieldError>{problem}</FieldError>
  </Field>
);

/** The Session's first goal and its definition of done, folded away until a person opens it. */
const GoalDisclosure = ({
  draft,
  held,
  onChange,
  problem,
}: {
  readonly draft: NewSessionDraft["goal"];
  readonly held: boolean;
  readonly onChange: Change;
  readonly problem?: string;
}) => (
  <details open={draft !== undefined || problem !== undefined}>
    <summary className="cursor-pointer text-muted-foreground">
      Goal and definition of done (optional)
    </summary>
    <div className="mt-2">
      <GoalFields
        disabled={held}
        draft={draft ?? EMPTY_GOAL}
        onChange={(next) => {
          onChange({ goal: next });
        }}
        {...(problem === undefined ? {} : { problem })}
      />
    </div>
  </details>
);

/** The step that failed and the Node's words for it; the Session it made before, with the way to it. */
const Failure = ({
  failure: { session, step, text },
  held,
  onOpen,
}: {
  readonly failure: StartFailure;
  readonly held: boolean;
  readonly onOpen: (session: StartedSession) => void;
}) => (
  <Alert data-testid="new-session-error" role="alert" variant="destructive">
    <AlertDescription className="font-semibold">{step}</AlertDescription>
    <AlertDescription className="grid gap-2 whitespace-pre-wrap break-words">
      <span data-testid="new-session-error-text">{text}</span>
      {session === undefined ? null : (
        <span>
          The Session exists.{" "}
          <Link
            className="underline underline-offset-4"
            href={sessionHref(session.projectId, session.sessionId)}
            onClick={(event) => {
              event.preventDefault();
              onOpen(session);
            }}
          >
            Open the Session
          </Link>
        </span>
      )}
      {held ? (
        <span>
          Retry sends the same requests again, so the Node makes no second
          Session.
        </span>
      ) : null}
    </AlertDescription>
  </Alert>
);

const BUTTON_LABEL: Readonly<Record<RunState["status"], string>> = {
  failed: "Retry",
  idle: "Start Session",
  running: "Starting…",
};

/** The step in flight or the failure, then Cancel and the button that starts the Session or tries again. */
const Outcome = ({
  held,
  onCancel,
  onOpen,
  state,
}: {
  readonly held: boolean;
  readonly onCancel: () => void;
  readonly onOpen: (session: StartedSession) => void;
  readonly state: RunState;
}) => (
  <>
    <div aria-live="polite" role="status">
      {state.status === "running" ? (
        <div
          className="flex items-center gap-2 text-muted-foreground"
          data-testid="new-session-step"
        >
          <Spinner aria-hidden="true" size="sm" />
          {STEP_TEXT[state.step]}
        </div>
      ) : null}
    </div>
    {state.status === "failed" ? (
      <Failure failure={state.failure} held={held} onOpen={onOpen} />
    ) : null}
    <DialogFooter className="gap-2">
      <Button onClick={onCancel} type="button" variant="ghost">
        Cancel
      </Button>
      <Button
        aria-disabled={state.status === "running"}
        type="submit"
        variant="outline"
      >
        {BUTTON_LABEL[state.status]}
      </Button>
    </DialogFooter>
  </>
);

/** The fields, the step or the failure, and the two buttons, as markup over a draft. */
export const NewSessionFields = ({
  draft,
  form,
  held,
  onCancel,
  onChange,
  onOpen,
  onSend,
  projects,
  state,
}: {
  readonly draft: NewSessionDraft;
  readonly form: NewSessionForm;
  readonly held: boolean;
  readonly onCancel: () => void;
  readonly onChange: Change;
  readonly onOpen: (session: StartedSession) => void;
  readonly onSend: () => void;
  readonly projects: readonly ProjectSummary[];
  readonly state: RunState;
}) => {
  const { goal, message, project, title } = form.problems;
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <ProjectField
        held={held}
        onChange={onChange}
        {...(project === undefined ? {} : { problem: project })}
        projectId={draft.projectId}
        projects={projects}
      />
      <MessageField
        held={held}
        message={draft.message}
        onChange={onChange}
        onSend={onSend}
        {...(message === undefined ? {} : { problem: message })}
      />
      <TitleField
        held={held}
        onChange={onChange}
        {...(title === undefined ? {} : { problem: title })}
        title={draft.title}
      />
      <GoalDisclosure
        draft={draft.goal}
        held={held}
        onChange={onChange}
        {...(goal === undefined ? {} : { problem: goal })}
      />
      {form.harnesses === undefined ? null : (
        <HarnessField
          harnesses={form.harnesses}
          harnessId={draft.harnessId}
          held={held}
          onChange={onChange}
        />
      )}
      <Outcome held={held} onCancel={onCancel} onOpen={onOpen} state={state} />
    </form>
  );
};

/** The open dialog's body: the state lives here, so each opening starts from an empty draft. */
const NewSessionBody = ({
  onClose,
  onStarted,
  opening,
  projects,
}: {
  readonly onClose: () => void;
  readonly onStarted: (session: StartedSession) => void;
  readonly opening: Opening;
  readonly projects: readonly ProjectSummary[];
}) => {
  const session = useNewSession({
    onStarted,
    ...(opening.projectId === undefined
      ? {}
      : { projectId: opening.projectId }),
    projects,
  });
  return (
    <NewSessionFields
      draft={session.draft}
      form={session.form}
      held={session.held}
      onCancel={onClose}
      onChange={session.handleChange}
      onOpen={onStarted}
      onSend={session.handleSend}
      projects={projects}
      state={session.state}
    />
  );
};

/**
 * The New Session dialog: a person picks a Project, writes the first message,
 * may name the Session and, when the Node lists them, a harness. Start
 * Session runs the SDK's session-creation flow and the dialog names the step
 * in flight; `onStarted` gets the Session once the Node took its first turn. A
 * step that fails keeps the input, names the step and shows the Node's
 * words, with the way to a Session the Node already made; Retry picks the
 * same requests up. Closing stops a run in flight and gives focus back to
 * the "+" that opened the dialog.
 */
export const NewSessionDialog = ({
  onClose,
  onStarted,
  opening,
  projects,
}: {
  readonly onClose: () => void;
  readonly onStarted: (session: StartedSession) => void;
  readonly opening?: Opening;
  readonly projects: readonly ProjectSummary[];
}) => (
  <Dialog
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
    open={opening !== undefined}
  >
    {opening === undefined ? null : (
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-md font-mono text-xs"
        onCloseAutoFocus={returnFocusTo(opening.trigger)}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            New Session
          </DialogTitle>
          <DialogDescription>
            Start a Session in one of your Projects with its first message.
          </DialogDescription>
        </DialogHeader>
        <NewSessionBody
          onClose={onClose}
          onStarted={onStarted}
          opening={opening}
          projects={projects}
        />
      </DialogContent>
    )}
  </Dialog>
);
