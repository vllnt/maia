"use client";

import { useRef, useState } from "react";

import { runInBrowser, useStoredText } from "../../../../browser-store";
import type { ConversationSubject } from "../../lookup";
import {
  choiceOf,
  choose,
  decodeChoice,
  DEFAULT_MODEL,
  MODEL_DEFAULT_EFFORT,
  phaseOf,
  type PickerChange,
  type PickerChoice,
  type PickerOffer,
  rememberChoice,
  rememberKey,
} from "../../picker";
import type {
  ConversationProps,
  ConversationViewProps,
  LiveProps,
} from "../model";

/**
 * What the picker offers this conversation: a new Session alone offers a
 * worktree, since worktrees belong to normal Sessions the message creates,
 * never to an Agent's chat or the Project's manager.
 */
export const offerFor = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
): PickerOffer | undefined => {
  if (subject.kind === "new" || options === undefined) return options;
  const { worktrees: _none, ...offer } = options;
  const { connectionId, executor } = subject.picker;
  if (
    phaseOf(subject.kind) !== "started" ||
    connectionId === undefined ||
    offer.accountModels === undefined
  )
    return offer;
  const catalog = offer.accountModels.get(connectionId);
  return {
    ...offer,
    executors: offer.executors.map((entry) => {
      if (entry.id !== executor || entry.connectionId === connectionId)
        return entry;
      const {
        modelAccounts: _oldAccounts,
        modelFacts: _oldFacts,
        ...kept
      } = entry;
      return { ...kept, connectionId, ...(catalog ?? { models: [] }) };
    }),
  };
};

/** The Project whose new Sessions remember the picker's last choice: a new Session's draft. */
const rememberedProject = (subject: ConversationSubject) =>
  phaseOf(subject.kind) === "new" ? subject.projectId : undefined;

/** Running model and effort always come from the Session, including after a local pick. */
export const currentChoice = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
  local: PickerChoice | undefined,
): PickerChoice => {
  const current = choiceOf(subject.picker, options, subject.machine);
  if (phaseOf(subject.kind) !== "started") return local ?? current;
  const { effort: _effort, model: _model, ...other } = local ?? {};
  return { ...current, ...other };
};

/**
 * The picker's selection; a change reaches `onPickerChange` too. A new
 * Session of a Project starts from the choice this browser last made there
 * while it still fits the offer; a choice made on this page wins.
 */
export const useChoice = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
  onPickerChange: ConversationProps["onPickerChange"],
) => {
  const [picked, setPicked] = useState<PickerChoice | undefined>();
  const projectId = rememberedProject(subject);
  const stored = useStoredText(rememberKey(projectId ?? ""));
  const recalled =
    projectId === undefined || options === undefined
      ? undefined
      : decodeChoice(stored, options);
  const choice = currentChoice(subject, options, picked ?? recalled);
  return {
    change: (change: PickerChange) => {
      if (options === undefined) return;
      const next = choose(choice, options, change);
      setPicked(next);
      if (projectId !== undefined)
        runInBrowser(rememberChoice(projectId, next));
      onPickerChange?.(next);
    },
    choice,
    ...(options === undefined ? {} : { offer: options }),
    setChoice: setPicked,
  };
};

/**
 * A picker change, and for a started Session whose data marks the model or
 * effort changeable, the same change sent to the Node (`onSettings`). A
 * refusal leaves the Node's choice in view. Ignore picks until the write
 * settles and submit each change at the revision the picker displays.
 */
export const chooseOf =
  (
    subject: ConversationSubject,
    {
      onPending,
      onSettings,
      pending,
    }: {
      readonly onPending?: (pending: boolean) => void;
      readonly onSettings: ConversationViewProps["onSettings"];
      readonly pending: { current: boolean };
    },
    {
      change,
      choice,
      offer,
    }: Pick<ReturnType<typeof useChoice>, "change" | "choice" | "offer">,
  ) =>
  (next: PickerChange) => {
    const { changeable, revision } = subject.picker;
    if (onSettings === undefined || phaseOf(subject.kind) !== "started") {
      change(next);
      return;
    }
    if (next.kind === "model" && next.value === DEFAULT_MODEL) return;
    const field =
      next.kind === "effort" && changeable?.effort === true
        ? "effort"
        : next.kind === "model" && changeable?.model === true
          ? "model"
          : undefined;
    if (field === undefined) {
      change(next);
      return;
    }
    const value =
      field === "effort" && next.value === MODEL_DEFAULT_EFFORT
        ? null
        : next.value;
    if (pending.current || choice[field] === value) return;
    const selected = offer === undefined ? choice : choose(choice, offer, next);
    pending.current = true;
    onPending?.(true);
    onSettings(
      {
        ...(field === "model"
          ? {
              model: next.value,
              ...(choice.effort === undefined
                ? {}
                : { effort: selected.effort ?? null }),
            }
          : { effort: value }),
        ...(revision === undefined ? {} : { expectedRevision: revision }),
      },
      () => {
        pending.current = false;
        onPending?.(false);
      },
    );
  };

export type Picked = {
  readonly choice: PickerChoice;
  readonly offer?: PickerOffer;
  readonly setChoice: (choice: PickerChoice) => void;
};

export const useSettings = (
  subject: ConversationSubject,
  onSettings: LiveProps["onSettings"],
  picked: ReturnType<typeof useChoice>,
) => {
  const pending = useRef(false);
  const [savingSettings, setSavingSettings] = useState(false);
  return {
    isSendHeld: () => pending.current,
    onChoose: (next: PickerChange) => {
      chooseOf(
        subject,
        { onPending: setSavingSettings, onSettings, pending },
        picked,
      )(next);
    },
    savingSettings,
  };
};
