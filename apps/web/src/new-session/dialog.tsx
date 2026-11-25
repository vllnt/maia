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
} from "@vllnt/ui";

import type { HarnessOption } from "../composer";
import type { CommandState } from "../host";
import type { ProjectSummary } from "../projects";

import type { Created } from "./commands";
import type { NewSessionDraft, NewSessionForm } from "./form";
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
  onChange,
  problem,
  projectId,
  projects,
}: {
  readonly onChange: Change;
  readonly problem?: string;
  readonly projectId: string;
  readonly projects: readonly ProjectSummary[];
}) => (
  <Field invalid={problem !== undefined}>
    <FieldLabel>Project</FieldLabel>
    <FieldControl>
      <NativeSelect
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
  onChange,
  problem,
  title,
}: {
  readonly onChange: Change;
  readonly problem?: string;
  readonly title: string;
}) => (
  <Field invalid={problem !== undefined}>
    <FieldLabel>Title</FieldLabel>
    <FieldControl>
      <Input
        autoComplete="off"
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
  onChange,
}: {
  readonly harnesses: readonly HarnessOption[];
  readonly harnessId: string;
  readonly onChange: Change;
}) => (
  <Field>
    <FieldLabel>Harness</FieldLabel>
    <FieldControl>
      <NativeSelect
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

/** The Node's words for a refusal, then Cancel and Create Session, which says so while the Node answers. */
const Outcome = ({
  onCancel,
  state,
}: {
  readonly onCancel: () => void;
  readonly state: CommandState<Created>;
}) => {
  const running = state.status === "running";
  return (
    <>
      {state.status === "failed" ? (
        <Alert
          data-testid="new-session-error"
          role="alert"
          variant="destructive"
        >
          <AlertDescription className="whitespace-pre-wrap break-words">
            {state.text}
          </AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter className="gap-2">
        <Button onClick={onCancel} type="button" variant="ghost">
          Cancel
        </Button>
        <Button aria-disabled={running} type="submit" variant="outline">
          {running ? "Creating…" : "Create Session"}
        </Button>
      </DialogFooter>
    </>
  );
};

/** The fields, the Node's words for a refusal, and the two buttons, as markup over a draft. */
export const NewSessionFields = ({
  attempted,
  draft,
  form,
  onCancel,
  onChange,
  onSend,
  projects,
  state,
}: {
  readonly attempted: boolean;
  readonly draft: NewSessionDraft;
  readonly form: NewSessionForm;
  readonly onCancel: () => void;
  readonly onChange: Change;
  readonly onSend: () => void;
  readonly projects: readonly ProjectSummary[];
  readonly state: CommandState<Created>;
}) => {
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
        onChange={onChange}
        {...(attempted && form.problems.project !== undefined
          ? { problem: form.problems.project }
          : {})}
        projectId={draft.projectId}
        projects={projects}
      />
      <TitleField
        onChange={onChange}
        {...(form.problems.title === undefined
          ? {}
          : { problem: form.problems.title })}
        title={draft.title}
      />
      {form.harnesses === undefined ? null : (
        <HarnessField
          harnesses={form.harnesses}
          harnessId={draft.harnessId}
          onChange={onChange}
        />
      )}
      <Outcome onCancel={onCancel} state={state} />
    </form>
  );
};

/** The open dialog's body: the state lives here, so each opening starts from an empty draft. */
const NewSessionBody = ({
  onClose,
  onCreated,
  opening,
  projects,
}: {
  readonly onClose: () => void;
  readonly onCreated: (created: Created) => void;
  readonly opening: Opening;
  readonly projects: readonly ProjectSummary[];
}) => {
  const session = useNewSession({
    onCreated,
    ...(opening.projectId === undefined
      ? {}
      : { projectId: opening.projectId }),
    projects,
  });
  return (
    <NewSessionFields
      attempted={session.attempted}
      draft={session.draft}
      form={session.form}
      onCancel={onClose}
      onChange={session.handleChange}
      onSend={session.handleSend}
      projects={projects}
      state={session.state}
    />
  );
};

/**
 * The New Session dialog: a person picks a Project, may name the Session and,
 * when the Node lists them, a harness, then Create Session sends
 * `session.create`. A refusal keeps the input and shows the Node's words.
 * Closing gives focus back to the "+" that opened it.
 */
export const NewSessionDialog = ({
  onClose,
  onCreated,
  opening,
  projects,
}: {
  readonly onClose: () => void;
  readonly onCreated: (created: Created) => void;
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
        className="w-[calc(100%-2rem)] max-w-md rounded-md font-mono text-xs"
        onCloseAutoFocus={returnFocusTo(opening.trigger)}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            New Session
          </DialogTitle>
          <DialogDescription>
            Create a Session in one of your Projects.
          </DialogDescription>
        </DialogHeader>
        <NewSessionBody
          onClose={onClose}
          onCreated={onCreated}
          opening={opening}
          projects={projects}
        />
      </DialogContent>
    )}
  </Dialog>
);
