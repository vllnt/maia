"use client";

import { useMemo } from "react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  EmptyState,
  Skeleton,
} from "@vllnt/ui";

import { FAULT_MESSAGES } from "../connection";
import { useResource } from "../host";
import { useProjectScope } from "../projects";

import { listSessions, type SessionRow } from "./sessions";

const SessionItem = ({ row }: { readonly row: SessionRow }) => (
  <li className="flex items-center justify-between gap-3 border-b border-border py-3">
    <span className="min-w-0 truncate font-medium">{row.title}</span>
    <span className="flex shrink-0 items-center gap-3 text-sm text-muted-foreground">
      <Badge size="sm" variant="secondary">
        {row.state}
      </Badge>
      <time dateTime={row.updatedAt}>{row.updatedLabel}</time>
    </span>
  </li>
);

const SessionsLoading = () => (
  <div
    aria-busy="true"
    aria-label="Loading Sessions"
    className="space-y-3"
    role="status"
  >
    <Skeleton className="h-10 w-full" />
    <Skeleton className="h-10 w-full" />
    <Skeleton className="h-10 w-full" />
  </div>
);

/**
 * The Sessions of the active Project, read from `session.list`: a skeleton
 * while the Node answers, the Node's words when it cannot, and an empty
 * state when the Project has no Session. It waits for the Project list first,
 * so a Session is never listed under the wrong Project.
 */
export const SessionsView = () => {
  const { active, projects } = useProjectScope();
  const projectId = active?.id;
  const program = useMemo(() => listSessions(projectId), [projectId]);
  const sessions = useResource(program, "offline");
  if (projects.status === "loading" || sessions.status === "loading")
    return <SessionsLoading />;
  if (sessions.status === "failed")
    return (
      <Alert variant="destructive">
        <AlertTitle>Sessions unavailable</AlertTitle>
        <AlertDescription>{FAULT_MESSAGES[sessions.fault]}</AlertDescription>
      </Alert>
    );
  return sessions.value.length === 0 ? (
    <EmptyState
      description="A Session appears here once an agent starts working in this Project."
      title="No Sessions yet"
    />
  ) : (
    <ul aria-label="Sessions">
      {sessions.value.map((row) => (
        <SessionItem key={row.id} row={row} />
      ))}
    </ul>
  );
};
