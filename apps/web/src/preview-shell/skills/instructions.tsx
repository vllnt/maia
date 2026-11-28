"use client";

import { SELECT } from "../settings";

import { type AgentEditor, AgentLevel } from "./agent-editor";
import {
  NativeSync,
  PlannedLevel,
  type ProjectFiles,
  ProjectLevel,
  StackBlock,
} from "./levels";
import type { InstructionStack, Level } from "./model";
import { LevelTabs, Picker } from "./parts";

type Entry = { readonly id: string; readonly name: string };

export type InstructionsSectionProps = {
  readonly agent: AgentEditor;
  readonly level: Level;
  readonly onLevel: (level: Level) => void;
  readonly onProject: (projectId: string) => void;
  readonly project: ProjectFiles;
  readonly projectId?: string;
  readonly projects: readonly Entry[];
  readonly stack: InstructionStack;
};

/** The level tabs, then the Project picker and, on the Agent level, the Agent picker. */
const Switcher = ({
  agent,
  level,
  onLevel,
  onProject,
  projectId,
  projects,
}: InstructionsSectionProps) => {
  const handleAgent = agent.onAgent;
  return (
    <div className="flex flex-col gap-y-3 lg:flex-row lg:items-center lg:justify-between lg:gap-x-4">
      <LevelTabs label="Instructions level" level={level} onLevel={onLevel} />
      {level === "project" || level === "agent" ? (
        <div className="flex flex-wrap items-center gap-3">
          <Picker
            className={SELECT}
            entries={projects}
            label="Project"
            onPick={onProject}
            {...(projectId === undefined ? {} : { value: projectId })}
          />
          {level === "agent" && agent.agents.status === "ready" ? (
            <Picker
              className={SELECT}
              entries={agent.agents.value ?? []}
              label="Agent"
              onPick={handleAgent}
              {...(agent.selected === undefined
                ? {}
                : { value: agent.selected })}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

/**
 * Settings › Rules and instructions: the level switcher with its pickers,
 * the chosen level, the order a Session receives the levels in, and this
 * machine's CLI toggle.
 */
export const InstructionsSection = (props: InstructionsSectionProps) => (
  <div className="space-y-6">
    <Switcher {...props} />
    {props.level === "user" || props.level === "workspace" ? (
      <PlannedLevel level={props.level} />
    ) : null}
    {props.level === "project" ? (
      <ProjectLevel project={props.project} />
    ) : null}
    {props.level === "agent" ? <AgentLevel editor={props.agent} /> : null}
    <StackBlock stack={props.stack} />
    <NativeSync />
  </div>
);
