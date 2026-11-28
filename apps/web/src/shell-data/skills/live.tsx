"use client";

import { useMemo, useState } from "react";

import type {
  AgentRecord,
  ProjectInstructions,
  SkillsSyncShowResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import type { Fault, WriteFailure } from "../../connection";
import { FAULT_MESSAGES } from "../../connection";
import {
  HostProvider,
  type LiveSource,
  type Loaded,
  useFlow,
  useLiveSource,
} from "../../host";
import { pathOf } from "../../preview-shell";
import { prefillNewSessionDraft } from "../../preview-shell/conversation";
import { usePreviewStore } from "../../preview-shell/frame";
import type { SettingsData } from "../../preview-shell/settings";
import {
  type HeldText,
  InstructionsSection,
  type Level,
  MISSING,
  type Read,
  SkillsSection,
} from "../../preview-shell/skills";
import { confirmAgentChange } from "../agents";

import {
  confirmRollback,
  previewInstruction,
  previewRollback,
} from "./commands";
import {
  agentsSource,
  executorsSource,
  overlaySource,
  pinSource,
} from "./reads";
import {
  instructionReceipt,
  instructionReview,
  rollbackReceipt,
  rollbackReview,
} from "./reviews";
import {
  bytesOf,
  executorColumnsOf,
  instructionStackOf,
  isSetKey,
  pinBadgeOf,
  pinViewOf,
  setKeyOf,
  STATUS_BADGE,
  syncMatrixOf,
  textLayer,
} from "./view";

/** The most an Agent's instruction may hold (`MAX_AGENT_INSTRUCTION_BYTES`). */
const AGENT_LIMIT_BYTES = 16_384;

/** The request a New Session of the Project starts with, for the person to finish. */
const CHANGE_REQUEST =
  "Change the repository's instructions (AGENTS.md, and CLAUDE.md if it exists): \n\nWork on a branch and open a pull request.";

/** A source that never reads: what a screen follows while it has nothing to ask for. */
const idle = <TValue,>(): LiveSource<TValue, Fault> => ({
  onDefect: "offline",
  read: Effect.never,
});

const valueOf = <TValue,>(state: Loaded<TValue, Fault>): TValue | undefined =>
  state.status === "ready" ? state.value : undefined;

const readOf = <TValue, TShown>(
  state: Loaded<TValue, Fault>,
  show: (value: TValue) => TShown | undefined,
): Read<TShown> => {
  if (state.status === "loading") return { status: "loading" };
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  const value = show(state.value);
  return value === undefined ? { status: "ready" } : { status: "ready", value };
};

const workspaceNameOf = (data: SettingsData): string =>
  data.workspaces.find(({ id }) => id === data.workspaceId)?.name ?? "";

/** Settings › Skills over the signed-in Node: the Workspace pin, rollback and this machine's sync matrix. */
const Skills = ({ data }: { readonly data: SettingsData }) => {
  const [level, setLevel] = useState<Level>("workspace");
  const [setKey, setSetKey] = useState(() => setKeyOf(workspaceNameOf(data)));
  const valid = isSetKey(setKey);
  const source = useMemo(
    () => (valid ? pinSource(setKey) : idle<SkillsSyncShowResult>()),
    [setKey, valid],
  );
  const { refresh, state } = useLiveSource(source);
  const executors = valueOf(useLiveSource(executorsSource).state);
  const rollback = useFlow({
    confirm: confirmRollback,
    onDone: refresh,
    preview: () => previewRollback(setKey),
    receipt: rollbackReceipt,
    review: rollbackReview,
  });
  const shown = valueOf(state);
  const pin = shown === undefined ? undefined : pinViewOf(shown);
  const pinState = valid
    ? state.status === "failed"
      ? ({ status: "failed", text: FAULT_MESSAGES[state.fault] } as const)
      : pin === undefined
        ? ({ status: "loading" } as const)
        : ({ pin, status: "ready" } as const)
    : ({
        status: "failed",
        text: "Type the set's key to read its pin.",
      } as const);
  const matrix =
    pin === undefined || executors === undefined
      ? undefined
      : syncMatrixOf({
          columns: executorColumnsOf(executors.detected, executors.installed),
          machine: data.node?.profile ?? "this Node",
          rows: pin.rows,
        });
  return (
    <SkillsSection
      level={level}
      {...(matrix === undefined ? {} : { matrix })}
      onLevel={setLevel}
      onSetKey={setSetKey}
      pin={pinState}
      {...(pin === undefined ? {} : { pinBadge: pinBadgeOf(pin) })}
      rollback={rollback}
      setKey={setKey}
      setKeyValid={valid}
      statusBadge={STATUS_BADGE}
    />
  );
};

const heldOf = (record: {
  readonly digest: string;
  readonly revision: string;
  readonly text: string;
}): HeldText => ({ ...record, bytes: bytesOf(record.text) });

const agentText = (agent: AgentRecord) => ({
  digest: agent.contentDigest,
  revision: agent.revision,
  text: agent.spec.instruction,
});

/** The Agent the screen shows: the Node's answer to the last confirm until the list catches up. */
const latestOf = (
  listed: AgentRecord | undefined,
  confirmed: AgentRecord | undefined,
): AgentRecord | undefined =>
  confirmed !== undefined &&
  confirmed.id === listed?.id &&
  Number(confirmed.revision) > Number(listed.revision)
    ? confirmed
    : listed;

/** One Project's Agents and the selected Agent's instruction editor. */
const useAgentEditor = (projectId: string | undefined) => {
  const source = useMemo(
    () =>
      projectId === undefined
        ? idle<readonly AgentRecord[]>()
        : agentsSource(projectId),
    [projectId],
  );
  const { refresh, state } = useLiveSource(source);
  const agents = valueOf(state) ?? [];
  const [picked, setPicked] = useState<string>();
  const [edit, setEdit] = useState<{
    readonly agentId: string;
    readonly text: string;
  }>();
  const [confirmed, setConfirmed] = useState<AgentRecord>();
  const selected = agents.find(({ id }) => id === picked) ?? agents[0];
  const agent = latestOf(selected, confirmed);
  const draft =
    edit !== undefined && edit.agentId === agent?.id
      ? edit.text
      : (agent?.spec.instruction ?? "");
  const save = useFlow({
    confirm: confirmAgentChange,
    onDone: (result) => {
      setConfirmed(result.agent);
      setEdit(undefined);
      refresh();
    },
    preview: () =>
      agent === undefined
        ? Effect.fail<WriteFailure>({ text: "Pick an Agent first." })
        : previewInstruction(agent, draft),
    receipt: instructionReceipt,
    review: instructionReview,
  });
  return {
    agent,
    editor: {
      agents: readOf(state, (items) =>
        items.map(({ id, spec }) => ({ id, name: spec.name })),
      ),
      ...(agent === undefined ? {} : { current: heldOf(agentText(agent)) }),
      draft,
      draftBytes: bytesOf(draft),
      limitBytes: AGENT_LIMIT_BYTES,
      onAgent: setPicked,
      onDraft: (text: string) => {
        if (agent !== undefined) setEdit({ agentId: agent.id, text });
      },
      onReset: () => {
        setEdit(undefined);
      },
      save,
      ...(agent === undefined ? {} : { selected: agent.id }),
    },
  };
};

/**
 * Settings › Rules and instructions over the signed-in Node: the level
 * switcher, a Project's repository files to read, with the way to change
 * them through a Session, the Node's note for it, an Agent's instruction
 * through `agents.change`, and the order a Session receives them in.
 */
const Instructions = ({ data }: { readonly data: SettingsData }) => {
  const { drafts } = usePreviewStore();
  const [level, setLevel] = useState<Level>("project");
  const [picked, setPicked] = useState<string>();
  const projectId =
    data.projects.find(({ id }) => id === picked)?.id ?? data.projects[0]?.id;
  const overlay = useLiveSource(
    useMemo(
      () =>
        projectId === undefined
          ? idle<null | ProjectInstructions>()
          : overlaySource(projectId),
      [projectId],
    ),
  ).state;
  const { agent, editor } = useAgentEditor(projectId);
  const note = readOf(overlay, (held) =>
    held === null || held.text.trim() === "" ? undefined : heldOf(held),
  );
  const noteText = valueOf(overlay);
  const stack = instructionStackOf([
    {
      level: "user",
      state: { kind: "missing", missing: MISSING.userInstructions },
    },
    {
      level: "workspace",
      state: { kind: "missing", missing: MISSING.workspaceInstructions },
    },
    noteText === undefined || noteText === null || noteText.text.trim() === ""
      ? {
          level: "project",
          state: { kind: "missing", missing: MISSING.repoFiles },
        }
      : textLayer("project", noteText),
    agent === undefined
      ? { level: "agent", state: { kind: "empty" } }
      : textLayer("agent", agentText(agent)),
  ]);
  return (
    <InstructionsSection
      agent={editor}
      level={level}
      onLevel={setLevel}
      onProject={setPicked}
      project={{
        ...(projectId === undefined
          ? {}
          : {
              change: {
                href: pathOf({
                  kind: "new-session",
                  projectId,
                  workspaceId: data.workspaceId,
                }),
                onOpen: () => {
                  prefillNewSessionDraft(drafts, projectId, CHANGE_REQUEST);
                },
              },
            }),
        overlay: note,
      }}
      {...(projectId === undefined ? {} : { projectId })}
      projects={data.projects}
      stack={stack}
    />
  );
};

/*
 * Each section mounts the page's connection itself, like every other live
 * entry: Settings renders it outside the frame's own provider, and a read
 * outside one throws (the section's "Couldn't load this section"). The
 * server render shows nothing until the page connects.
 */

/** Settings › Skills over the page's connection. */
export const SkillsLive = ({ data }: { readonly data: SettingsData }) => (
  <HostProvider fallback={null}>
    <Skills data={data} />
  </HostProvider>
);

/** Settings › Rules and instructions over the page's connection. */
export const InstructionsLive = ({ data }: { readonly data: SettingsData }) => (
  <HostProvider fallback={null}>
    <Instructions data={data} />
  </HostProvider>
);
