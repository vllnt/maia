import { type ReactNode, useMemo, useState } from "react";

import { useHost } from "../host/index.js";
import { FaultNotice, Loading, useLoaded } from "../records/index.js";

type Choice = { readonly id: string; readonly label: string };

const Select = ({
  choices,
  label,
  onChange,
  value,
}: {
  readonly choices: readonly Choice[];
  readonly label: string;
  readonly onChange: (id: string) => void;
  readonly value: string;
}) => (
  <label className="scope-choice">
    <span>{label}</span>
    <select
      onChange={(event) => {
        onChange(event.currentTarget.value);
      }}
      value={value}
    >
      {choices.map(({ id, label: text }) => (
        <option key={id} value={id}>
          {text}
        </option>
      ))}
    </select>
  </label>
);

/**
 * Lets a person pick the Project whose records the screen shows. The first
 * Project is the default. A Node that lacks, denies or does not answer the
 * Project list shows that, never a guessed Project.
 */
export const ProjectScope = ({
  children,
  noun,
}: {
  readonly children: (projectId: string) => ReactNode;
  /** What belongs to a Project, in plural: `Agents`. */
  readonly noun: string;
}) => {
  const { reads } = useHost();
  const projects = useLoaded(reads.projects);
  const [chosen, setChosen] = useState<string | undefined>();
  if (projects.status === "loading") return <Loading what="Projects" />;
  if (projects.status !== "ready")
    return (
      <FaultNotice
        fault={projects.status}
        unavailable="The Node must serve project.list."
      />
    );
  const [first] = projects.value;
  if (first === undefined)
    return (
      <p className="empty">
        No Projects on this Node yet. {noun} belong to a Project.
      </p>
    );
  const selected = projects.value.find(({ id }) => id === chosen) ?? first;
  return (
    <>
      <div className="scope">
        <Select
          choices={projects.value.map(({ id, name }) => ({ id, label: name }))}
          label="Project"
          onChange={setChosen}
          value={selected.id}
        />
      </div>
      {children(selected.id)}
    </>
  );
};

/** Lets a person pick one Session of a Project; the first is the default. */
export const SessionScope = ({
  children,
  projectId,
}: {
  readonly children: (sessionId: string) => ReactNode;
  readonly projectId: string;
}) => {
  const { reads } = useHost();
  const read = useMemo(() => reads.sessions(projectId), [reads, projectId]);
  const sessions = useLoaded(read);
  const [chosen, setChosen] = useState<string | undefined>();
  if (sessions.status === "loading") return <Loading what="Sessions" />;
  if (sessions.status !== "ready")
    return (
      <FaultNotice
        fault={sessions.status}
        unavailable="The Node must serve session.list."
      />
    );
  const [first] = sessions.value;
  if (first === undefined)
    return (
      <p className="empty">
        No Sessions in this Project yet. Interactions belong to a Session.
      </p>
    );
  const selected = sessions.value.find(({ id }) => id === chosen) ?? first;
  return (
    <>
      <div className="scope">
        <Select
          choices={sessions.value.map(({ id, state, title }) => ({
            id,
            label: `${title ?? id} · ${state}`,
          }))}
          label="Session"
          onChange={setChosen}
          value={selected.id}
        />
      </div>
      {children(selected.id)}
    </>
  );
};
