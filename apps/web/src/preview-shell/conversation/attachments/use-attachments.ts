"use client";

import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useState,
} from "react";

import type {
  AttachmentPolicy,
  AttachmentPort,
  ReadAttachedFile,
} from "../../frame";

import {
  addRead,
  type HeldFiles,
  NO_FILES,
  offReason,
  sizeText,
  withPolicy,
} from "./admit";

/** A conversation's reach to files: what its Session takes and a reader for picked files. */
export type ConversationAttachments = {
  /** Reads a file a turn of the Session carried, by its digest; absent shows its name alone. */
  readonly file?: ReadAttachedFile;
  readonly policy: (onPolicy: (policy: AttachmentPolicy) => void) => void;
  readonly read: AttachmentPort["read"];
};

/** A file as its chip shows it. */
export type FileChip = {
  readonly id: string;
  readonly name: string;
  readonly size: string;
};

/** What the composer draws for files and calls back with: the "+", its chips and the words under them. */
export type ComposerAttach = {
  /** The media types the file chooser offers. */
  readonly accept: string;
  readonly chips: readonly FileChip[];
  /** Why the "+" is off; absent when it takes files. */
  readonly off?: string;
  readonly onAdd: (files: readonly File[]) => void;
  readonly onRemove: (id: string) => void;
  /** Why the last add left a file out. */
  readonly problem?: string;
};

/** The chooser's types and a chip per held file. */
const shownOf = ({ files, policy }: HeldFiles) => ({
  accept: policy?.status === "ready" ? policy.mediaTypes.join(",") : "",
  chips: files.map(({ byteLength, id, name }) => ({
    id,
    name,
    size: sizeText(byteLength),
  })),
});

/**
 * The composer's view of the held files: chips, the chooser's types, why
 * the "+" is off, and the adds and removals that change `held`. While the
 * Node has not answered, an add reads the files and holds them for the
 * policy; once the policy turns files away, an add reads nothing and says
 * why.
 */
export const attachOf = (
  held: HeldFiles,
  port: ConversationAttachments,
  update: Dispatch<SetStateAction<HeldFiles>>,
): ComposerAttach => {
  const off = offReason(held.policy);
  return {
    ...shownOf(held),
    ...(off === undefined ? {} : { off }),
    onAdd: (files) => {
      if (files.length === 0) return;
      if (held.policy !== undefined && off !== undefined)
        update((current) => ({ ...current, problem: off }));
      else
        port.read(files, (read) => {
          update((current) => addRead(current, read));
        });
    },
    onRemove: (id) => {
      update((current) => ({
        ...current,
        files: current.files.filter((file) => file.id !== id),
        problem: undefined,
      }));
    },
    ...(held.problem === undefined ? {} : { problem: held.problem }),
  };
};

/**
 * The files the next message carries: it asks the Node once what this
 * conversation's Session takes, reads what the person picks, keeps each
 * file that fits and says why one does not. Absent `port`: no "+".
 */
export const useAttachments = (port: ConversationAttachments | undefined) => {
  const [held, setHeld] = useState(NO_FILES);
  const ask = useEffectEvent(() => {
    port?.policy((policy) => {
      setHeld((current) => withPolicy(current, policy));
    });
  });
  useEffect(() => {
    ask();
  }, []);
  if (port === undefined) return;
  return {
    attach: attachOf(held, port, setHeld),
    /** Empties the composer's files once the Node took the message that carried them. */
    clear: () => {
      setHeld((current) => ({ ...current, files: [], problem: undefined }));
    },
    files: held.files,
  };
};
