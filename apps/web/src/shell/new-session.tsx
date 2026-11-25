"use client";

import { useCallback } from "react";

import { useSidebar } from "@vllnt/ui";
import { useRouter } from "next/navigation";

import { sessionHref } from "../navigation";
import { type Created, NewSessionDialog, type Opening } from "../new-session";
import type { ProjectSummary } from "../projects";
import { useSessionsScope } from "../sessions";

/**
 * The New Session dialog in the shell. A created Session closes the dialog
 * and the sidebar overlay, reads the Sessions again and opens the new one in
 * the centre.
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
  const onCreated = useCallback(
    ({ projectId, sessionId }: Created) => {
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
      onCreated={onCreated}
      {...(opening === undefined ? {} : { opening })}
      projects={projects}
    />
  );
};
