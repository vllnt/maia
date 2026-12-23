"use client";

import { useId } from "react";

import { cn, Input } from "@vllnt/ui";

import {
  Block,
  Field,
  FieldList,
  INPUT,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  shortId,
} from "../settings";
import { StatusChip } from "../settings";

import { Matrix } from "./matrix";
import { MISSING } from "./model";
import {
  type Badge,
  type FlowControls,
  type Level,
  LEVELS,
  type PinView,
  type SkillRow,
  type SkillStatus,
  type SyncMatrix,
} from "./model";
import { FlowRow, LevelTabs, MissingRow } from "./parts";

/** The Workspace pin as the page holds it: loading, the Node's refusal, or the pin. */
export type PinState =
  | { readonly pin: PinView; readonly status: "ready" }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };

export type SkillsSectionProps = {
  readonly level: Level;
  /** The sync matrix of this machine, once the Node gave the CLIs and the pin. */
  readonly matrix?: SyncMatrix;
  readonly onLevel: (level: Level) => void;
  readonly onSetKey: (key: string) => void;
  readonly pin: PinState;
  /** The pin's state in words. */
  readonly pinBadge?: Badge;
  /** Rollback's flow; the row's button is off while the pin holds no earlier set. */
  readonly rollback: FlowControls;
  readonly setKey: string;
  /** Whether `setKey` is a key the Node takes. */
  readonly setKeyValid: boolean;
  /** The status words of each Skill state. */
  readonly statusBadge: Readonly<Record<SkillStatus, Badge>>;
};

const levelName = (level: Level): string =>
  LEVELS.find(({ id }) => id === level)?.label ?? level;

/** One Skill: name, the level that wins, its digest and its state; below `md` the digest goes. */
const SkillLine = ({
  badge,
  row,
}: {
  readonly badge: Badge;
  readonly row: SkillRow;
}) => (
  <Item className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 md:grid-cols-[minmax(0,1fr)_7rem_9rem_auto]">
    <span className={cn("min-w-0 truncate", ROW_TEXT, MEDIUM, PRIMARY)}>
      {row.name}
      {row.shadows.length === 0 ? null : (
        <span className={cn("block truncate", META_TEXT, MUTED)}>
          {levelName(row.level)} hides {row.shadows.map(levelName).join(", ")}
        </span>
      )}
    </span>
    <span className={cn("hidden md:block", ROW_TEXT, SECONDARY)}>
      {levelName(row.level)}
    </span>
    <span
      className={cn("hidden truncate tabular-nums md:block", META_TEXT, MUTED)}
    >
      {row.digest === undefined ? "—" : shortId(row.digest)}
    </span>
    <StatusChip tone={badge.tone}>{badge.text}</StatusChip>
  </Item>
);

/** The key the Node files the Workspace set under: a free slug today, the Workspace's id later (SK-9). */
const KeyField = ({
  onSetKey,
  setKey,
  valid,
}: {
  readonly onSetKey: (key: string) => void;
  readonly setKey: string;
  readonly valid: boolean;
}) => {
  const id = useId();
  return (
    <Item>
      <div className="flex flex-col gap-y-1.5 sm:flex-row sm:items-center sm:gap-x-4">
        <label
          className={cn(ROW_TEXT, SECONDARY, "sm:w-44 sm:shrink-0")}
          htmlFor={id}
        >
          Set key
        </label>
        <Input
          aria-invalid={!valid}
          className={cn(INPUT, "sm:max-w-xs")}
          id={id}
          onChange={(event) => {
            onSetKey(event.target.value);
          }}
          spellCheck={false}
          value={setKey}
        />
      </div>
      <p className={cn("mt-1 sm:pl-48", META_TEXT, MUTED)}>
        {valid
          ? "The Node files a Workspace set under a key you choose, not under the Workspace itself."
          : "Lowercase letters, digits and dashes, starting with a letter or digit, at most 63."}
      </p>
    </Item>
  );
};

const PinFields = ({
  badge,
  pin,
}: {
  readonly badge?: Badge;
  readonly pin: PinView;
}) => (
  <FieldList>
    <Field label="State">
      {badge === undefined ? null : (
        <StatusChip tone={badge.tone}>{badge.text}</StatusChip>
      )}
    </Field>
    {pin.kind === "pinned" ? (
      <>
        <Field label="Pin">
          <span className="tabular-nums">{shortId(pin.digest, 19)}</span>
        </Field>
        <Field label="From commit">
          <span className="tabular-nums">{pin.commit.slice(0, 12)}</span>
        </Field>
        <Field label="Previous pin">
          {pin.previousDigest === undefined ? (
            <span className={MUTED}>None: this is the first set here.</span>
          ) : (
            <span className="tabular-nums">
              {shortId(pin.previousDigest, 19)}
            </span>
          )}
        </Field>
      </>
    ) : (
      <Field label="Pin">
        <span className={MUTED}>
          No set was applied on this Node under this key.
        </span>
      </Field>
    )}
  </FieldList>
);

/** The key field and the pin's fields, or the Node's words while there is no pin to show. */
const PinBlock = ({
  onSetKey,
  pin,
  pinBadge,
  setKey,
  setKeyValid,
}: SkillsSectionProps) => (
  <Block title="Workspace set on this Node">
    <ItemList>
      <KeyField onSetKey={onSetKey} setKey={setKey} valid={setKeyValid} />
    </ItemList>
    {pin.status === "loading" ? (
      <p className={cn("px-4 py-2.5", ROW_TEXT, MUTED)}>Reading the pin…</p>
    ) : null}
    {pin.status === "failed" ? (
      <p className={cn("px-4 py-2.5", ROW_TEXT, SECONDARY)} role="alert">
        {pin.text}
      </p>
    ) : null}
    {pin.status === "ready" ? (
      <PinFields badge={pinBadge} pin={pin.pin} />
    ) : null}
  </Block>
);

const SkillList = ({
  pin,
  statusBadge,
}: {
  readonly pin: PinView;
  readonly statusBadge: SkillsSectionProps["statusBadge"];
}) => (
  <Block count={pin.rows.length} title="Skills">
    <ItemList>
      {pin.rows.length === 0 ? (
        <Item>
          <p className={cn(ROW_TEXT, MUTED)}>
            The set holds no Skill on this Node.
          </p>
        </Item>
      ) : (
        pin.rows.map((row) => (
          <SkillLine badge={statusBadge[row.status]} key={row.name} row={row} />
        ))
      )}
    </ItemList>
  </Block>
);

/** Rollback when the pin has an earlier set, and the changes that wait on the Node. */
const Changes = ({
  canRollBack,
  rollback,
}: {
  readonly canRollBack: boolean;
  readonly rollback: FlowControls;
}) => (
  <Block title="Changes">
    <ItemList>
      <FlowRow
        controls={rollback}
        detail="Restore the set this Node pinned before its current one."
        {...(canRollBack
          ? {}
          : { disabled: "There is no earlier pin under this key to restore." })}
        label="Roll back"
      />
      <MissingRow missing={MISSING.setApply} />
      <MissingRow missing={MISSING.addSkill} />
    </ItemList>
  </Block>
);

/** The Workspace tab: the key, the pin on this Node, its Skills, rollback and the sync matrix. */
const WorkspaceSkills = (props: SkillsSectionProps) => {
  const ready = props.pin.status === "ready" ? props.pin.pin : undefined;
  return (
    <>
      <PinBlock {...props} />
      {ready === undefined ? null : (
        <SkillList pin={ready} statusBadge={props.statusBadge} />
      )}
      <Changes
        canRollBack={
          ready?.kind === "pinned" && ready.previousDigest !== undefined
        }
        rollback={props.rollback}
      />
      {props.matrix === undefined ? null : <Matrix matrix={props.matrix} />}
    </>
  );
};

/** Settings › Skills: the level switcher, then what the Node holds at that level. */
export const SkillsSection = (props: SkillsSectionProps) => (
  <div className="space-y-6">
    <LevelTabs
      label="Skills level"
      level={props.level}
      onLevel={props.onLevel}
    />
    {props.level === "workspace" ? <WorkspaceSkills {...props} /> : null}
    {props.level === "user" ? (
      <Block title="Your Skills">
        <ItemList>
          <MissingRow missing={MISSING.userSkills} />
        </ItemList>
      </Block>
    ) : null}
    {props.level === "project" ? (
      <Block title="Project Skills">
        <ItemList>
          <MissingRow missing={MISSING.projectSkills} />
          <MissingRow missing={MISSING.repoFiles} />
        </ItemList>
      </Block>
    ) : null}
    {props.level === "agent" ? (
      <>
        <Block title="Agent Skills">
          <ItemList>
            <MissingRow missing={MISSING.agentSkills} />
          </ItemList>
        </Block>
        <Notice>
          An Agent picks from the Skills its levels resolve to; it never adds
          one.
        </Notice>
      </>
    ) : null}
    <Notice>
      A name held at two levels resolves to the more specific one: Agent over
      Project over Workspace over You. When the two copies differ, the list
      marks it shadowed.
    </Notice>
  </div>
);
