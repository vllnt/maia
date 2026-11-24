"use client";

import { useCallback, useState } from "react";

import type { Session } from "@maiaos/sdk";
import { Alert, AlertDescription } from "@vllnt/ui";

import type { Fault } from "../connection";
import type { Loaded } from "../host";
import type { ActiveTurn } from "../stream";

import {
  confirmSteer,
  previewSteer,
  queueMessage,
  type SteerPreview,
} from "./commands";
import { Field } from "./field";
import { Footer } from "./footer";
import type { HarnessOption } from "./harness-options";
import {
  composerStateOf,
  modeFor,
  placeholderFor,
  type SendMode,
  sendProblem,
} from "./send-mode";
import { SteerConfirmation } from "./steer-confirmation";
import { useSend } from "./use-send";

type Props = {
  readonly harnesses: Loaded<readonly HarnessOption[], Fault>;
  /** Called after the Node took a message, so the screen reads again. */
  readonly onSent: () => void;
  readonly session: Session;
  /** The turn that runs now; absent when none does. */
  readonly turn?: ActiveTurn;
};

/** What the composer says under the field: the Node's refusal, or why Send waits. */
const Notices = ({
  failure,
  problem,
}: {
  readonly failure?: string;
  readonly problem?: string;
}) => (
  <>
    {failure === undefined ? null : (
      <Alert role="alert" variant="destructive">
        <AlertDescription>{failure}</AlertDescription>
      </Alert>
    )}
    {problem === undefined ? null : (
      <p className="text-muted-foreground">{problem}</p>
    )}
  </>
);

/**
 * The reply field of a Session. A dashed container holds a disabled attach
 * button and the field; under it, the harness line and a bordered Send. While
 * a turn runs the field says whether a message queues behind the turn or
 * steers it live, and a quiet toggle chooses. A steer asks the Node to
 * preview, then the person confirms. The Node's own error text shows on a
 * refusal.
 */
export const Composer = ({ harnesses, onSent, session, turn }: Props) => {
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<SendMode>("queue");
  const [preview, setPreview] = useState<SteerPreview | undefined>();
  const send = useSend();
  const state = composerStateOf(session, turn !== undefined);
  const mode = modeFor(state, chosen);
  const problem = sendProblem(text);
  const blocked = state === "closed" || problem !== undefined || send.busy;
  const sent = useCallback(() => {
    setText("");
    setPreview(undefined);
    onSent();
  }, [onSent]);
  const submit = () => {
    if (blocked) return;
    send.clear();
    const message = { revision: session.revision, text };
    if (mode === "steer" && turn !== undefined)
      send.previewing.run(
        previewSteer({ ...message, turnId: turn.id }),
        setPreview,
      );
    else
      send.queue.run(queueMessage({ ...message, sessionId: session.id }), sent);
  };
  return (
    <div className="shrink-0 space-y-2 p-3 font-mono text-xs">
      <Field
        disabled={state === "closed"}
        onChange={(next) => {
          setText(next);
          setPreview(undefined);
        }}
        onSubmit={submit}
        placeholder={placeholderFor(state, mode)}
        value={text}
      />
      {preview === undefined ? null : (
        <SteerConfirmation
          busy={send.busy}
          onCancel={() => {
            setPreview(undefined);
          }}
          onConfirm={() => {
            send.clear();
            send.confirming.run(confirmSteer(preview), sent);
          }}
          path={preview.path}
        />
      )}
      <Notices
        failure={send.failure?.text}
        problem={text.trim() === "" ? undefined : problem}
      />
      <Footer
        blocked={blocked}
        harnesses={harnesses}
        mode={mode}
        onMode={(next) => {
          setChosen(next);
          setPreview(undefined);
        }}
        onSubmit={submit}
        running={state === "running"}
        session={session}
      />
    </div>
  );
};
