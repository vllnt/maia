"use client";

import { useCallback } from "react";

import { useSidebar } from "@vllnt/ui";
import { useRouter } from "next/navigation";

import { sessionHref } from "../navigation";
import {
  NewSessionDialog,
  type Opening,
  type StartedSession,
} from "../new-session";
import type { ProjectSummary } from "../projects";
import { useSessionsScope } from "../sessions";

/**
 * The New Session dialog in the shell. A started Session, or one a person
 * opens after a step failed, closes the dialog and the sidebar overlay, reads
 * the Sessions again and opens in the centre.
 */
export const ShellNewSession = ({
  onClose,
  opening,
  projects,
}: {
  readonly onClose: () => void;
  readonly opening?: Opening;
  readonly projects: readonly ProjectSummary[];
}) => {
  const router = useRouter();
  const { refresh } = useSessionsScope();
  const { setOpen } = useSidebar();
  const onStarted = useCallback(
    ({ projectId, sessionId }: StartedSession) => {
      onClose();
      setOpen(false);
      refresh();
      router.push(sessionHref(projectId, sessionId));
    },
    [onClose, refresh, router, setOpen],
  );
  return (
    <NewSessionDialog
      onClose={onClose}
      onStarted={onStarted}
      {...(opening === undefined ? {} : { opening })}
      projects={projects}
    />
  );
};
