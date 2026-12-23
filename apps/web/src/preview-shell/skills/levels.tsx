"use client";

import { cn, Switch } from "@vllnt/ui";

import {
  Block,
  Field,
  FieldList,
  Item,
  ItemList,
  LinkButton,
  MEDIUM,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  shortId,
  SWITCH,
} from "../settings";
import { TONE_TEXT } from "../settings";

import { MISSING } from "./model";
import { type InstructionStack, type Layer, type Level, LEVELS } from "./model";
import { MissingRow, MissingText } from "./parts";

/** A text the Node holds for a level, as the page shows it without an editor. */
export type HeldText = {
  readonly bytes: number;
  readonly digest: string;
  readonly revision: string;
  readonly text: string;
};

/** What one read gave: still loading, the Node's refusal, or the value (none when nothing exists). */
export type Read<TValue> =
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value?: TValue };

export type ProjectFiles = {
  /** Opens a New Session of the Project with the change request typed in. */
  readonly change?: { readonly href: string; readonly onOpen: () => void };
  /** The note the Node keeps for the Project apart from its repository. */
  readonly overlay: Read<HeldText>;
};

const KIB = 1024;

/** A size in KiB with one decimal, as the stack and the editor print it. */
export const kib = (bytes: number) => (bytes / KIB).toFixed(1);

export const levelName = (level: Level): string =>
  LEVELS.find(({ id }) => id === level)?.label ?? level;

const FOOT = "border-t border-[oklch(var(--shell-divider))] px-4 py-2";

/** One level of the stack: its text's revision and size, nothing written, or the ask it waits on. */
const LayerLine = ({ layer }: { readonly layer: Layer }) => (
  <Item className="flex flex-col gap-y-0.5 sm:flex-row sm:items-baseline sm:gap-x-4">
    <span className={cn(ROW_TEXT, MEDIUM, PRIMARY, "sm:w-28 sm:shrink-0")}>
      {levelName(layer.level)}
    </span>
    <span className="min-w-0 flex-1">
      {layer.state.kind === "text" ? (
        <span className={cn(ROW_TEXT, SECONDARY, "tabular-nums")}>
          rev {layer.state.revision} · {kib(layer.state.bytes)} KiB ·{" "}
          {shortId(layer.state.digest)}
        </span>
      ) : null}
      {layer.state.kind === "empty" ? (
        <span className={cn(ROW_TEXT, MUTED)}>Nothing written</span>
      ) : null}
      {layer.state.kind === "missing" ? (
        <MissingText missing={layer.state.missing} />
      ) : null}
    </span>
  </Item>
);

/** The order a Session receives the levels in, the later winning, and the bundle's size. */
export const StackBlock = ({ stack }: { readonly stack: InstructionStack }) => (
  <Block title="What a Session receives, in order">
    <ItemList>
      {stack.layers.map((layer) => (
        <LayerLine key={layer.level} layer={layer} />
      ))}
    </ItemList>
    <p
      className={cn(
        FOOT,
        "tabular-nums",
        META_TEXT,
        stack.over ? TONE_TEXT.broken : MUTED,
      )}
    >
      {kib(stack.totalBytes)}/{kib(stack.capBytes)} KiB from the levels the Node
      gave.
      {stack.largest === undefined
        ? " A later level wins a conflict."
        : ` Over the cap: ${levelName(stack.largest)} holds the most.`}{" "}
      What one executor receives in the end isn&apos;t shown yet.
    </p>
  </Block>
);

/** The repository files, and the button that asks a Session to change them. */
const RepositoryFiles = ({
  change,
}: {
  readonly change: ProjectFiles["change"];
}) => {
  const handleOpen = change?.onOpen;
  return (
    <Block title="Repository files">
      <ItemList>
        <Item>
          <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>AGENTS.md · CLAUDE.md</p>
          <p className={cn(META_TEXT, SECONDARY)}>
            The Project&apos;s instructions are its repository files; this page
            reads them and never writes them. They change on a Session&apos;s
            branch and reach the default branch through a pull request.
          </p>
        </Item>
        <MissingRow missing={MISSING.repoFiles} />
        <Item className="flex flex-col gap-y-2 sm:flex-row sm:items-center sm:justify-between sm:gap-x-4">
          <p className={cn("min-w-0", ROW_TEXT, PRIMARY)}>
            Ask a Session to change them: it opens a branch and a pull request.
          </p>
          {change === undefined ? (
            <span className={cn(META_TEXT, MUTED)}>Pick a Project first.</span>
          ) : (
            <LinkButton href={change.href} onClick={handleOpen}>
              Change through a Session
            </LinkButton>
          )}
        </Item>
      </ItemList>
    </Block>
  );
};

/** The Node's own note for the Project, shown as text with no editor. */
const NodeNote = ({ note }: { readonly note: HeldText }) => (
  <Block title="Node note for this Project">
    <FieldList>
      <Field label="Revision">
        <span className="tabular-nums">
          {note.revision} · {kib(note.bytes)} KiB
        </span>
      </Field>
    </FieldList>
    <pre
      className={cn(
        "m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words px-4 py-3",
        ROW_TEXT,
        PRIMARY,
      )}
    >
      {note.text}
    </pre>
    <p className={cn(FOOT, META_TEXT, MUTED)}>
      The Node adds this note to every Session of the Project, on every branch.
      This page has no editor for it: change the repository files instead.
    </p>
  </Block>
);

export const ProjectLevel = ({
  project,
}: {
  readonly project: ProjectFiles;
}) => (
  <>
    <RepositoryFiles change={project.change} />
    {project.overlay.status === "ready" &&
    project.overlay.value !== undefined ? (
      <NodeNote note={project.overlay.value} />
    ) : null}
    {project.overlay.status === "failed" ? (
      <Notice>
        The Node did not give the Project&apos;s note: {project.overlay.text}
      </Notice>
    ) : null}
  </>
);

/** The You and Workspace levels: what each would hold, and the ask that would give it. */
export const PlannedLevel = ({ level }: { readonly level: Level }) => (
  <Block
    title={
      level === "user"
        ? "Your instructions and rules"
        : "Workspace instructions and rules"
    }
  >
    <ItemList>
      <MissingRow
        missing={
          level === "user"
            ? MISSING.userInstructions
            : MISSING.workspaceInstructions
        }
      />
    </ItemList>
  </Block>
);

/** One machine's toggle for writing Maia's files into each CLI's own folders: off until SK-4. */
export const NativeSync = () => (
  <Block title="This machine's CLIs">
    <ItemList>
      <Item className="flex items-start justify-between gap-x-4">
        <div className="min-w-0">
          <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)} id="keep-clis-in-sync">
            Keep my CLIs in sync
          </p>
          <p className={cn(META_TEXT, SECONDARY)}>
            Off. Sessions Maia starts get the Project and Agent text at launch
            either way; the You and Workspace levels aren&apos;t synced yet.
            Maia never edits your own CLAUDE.md.
          </p>
        </div>
        <Switch
          aria-labelledby="keep-clis-in-sync"
          checked={false}
          className={SWITCH}
          disabled
        />
      </Item>
    </ItemList>
  </Block>
);
