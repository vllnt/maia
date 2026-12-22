import { StatusChip } from "../..";
import {
  ActionRow,
  Block,
  Field,
  FieldList,
  formatInstant,
  GapField,
  LinkButton,
  relativeText,
  SCREENS,
  shortId,
  type WithParts,
} from "../..";
import { machineHref, THIS_MACHINE_ID } from "../../machines";

import {
  LIFECYCLE,
  POLICY_LABEL,
  reachText,
  sandboxText,
  storageText,
  updateView,
} from "./node-health";
/** The Node behind this page: its state and its private network listener. */
export const NodeSection = ({
  data,
}: {
  readonly data: WithParts<"node" | "reach">;
}) => {
  const { node, now, reach } = data;
  const lifecycle = LIFECYCLE[node.lifecycle];
  const running = relativeText(node.startedAt, now);
  return (
    <Block title="Node">
      <FieldList>
        <Field label="Status">
          <StatusChip tone={lifecycle.tone}>{lifecycle.label}</StatusChip>
        </Field>
        {node.version === undefined ? (
          <GapField
            label="Version"
            reason="This Node predates the version field, so it does not say."
          />
        ) : (
          <Field label="Version">{node.version}</Field>
        )}
        <Field label="Profile">{node.profile}</Field>
        <Field label="Instance">
          <span className="font-mono">{shortId(node.instanceId)}</span>
        </Field>
        <Field label="Running since">
          {formatInstant(node.startedAt)}
          {running === undefined ? "" : ` · ${running}`}
        </Field>
        <Field label="Storage">{storageText(node)}</Field>
        <Field label="Private network">{reachText(reach)}</Field>
        <Field label="Sandbox">{sandboxText(node)}</Field>
        {node.hostAuthority === undefined ? null : (
          <Field label="Host authority">
            {node.hostAuthority === "enabled" ? "Allowed" : "Not allowed"}
          </Field>
        )}
        {node.admissionCaps === undefined ? null : (
          <Field label="Session limit">
            {node.admissionCaps.maximumActiveSessions} at once
          </Field>
        )}
      </FieldList>
      <ActionRow
        detail="Live CPU, RAM and disk, executors and the Sessions running here."
        title="This machine"
      >
        <LinkButton href={machineHref(THIS_MACHINE_ID)}>Open</LinkButton>
      </ActionRow>
      <ActionRow
        detail="Sign in the coding CLIs, import their sessions, add Projects and machines."
        title="Setup"
      >
        <LinkButton href={SCREENS.onboarding.href}>Set up</LinkButton>
      </ActionRow>
    </Block>
  );
};

/** What the updater last found and its policy. */
export const UpdatesSection = ({
  data,
}: {
  readonly data: WithParts<"update">;
}) => {
  const { now, update } = data;
  const found = updateView(update, now);
  return (
    <Block title="Updates">
      <FieldList>
        <Field label="Status">
          <StatusChip tone={found.headline.tone}>
            {found.headline.label}
          </StatusChip>
        </Field>
        <Field label="Running">{update.current}</Field>
        <Field label="Channel">{update.channel}</Field>
        <Field label="When one is found">{POLICY_LABEL[update.policy]}</Field>
        <Field label="Last checked">{found.checked}</Field>
      </FieldList>
      <ActionRow
        detail="Install a release, roll back, and read the history."
        title="Updates screen"
      >
        <LinkButton href={SCREENS.updates.href}>Open Updates</LinkButton>
      </ActionRow>
    </Block>
  );
};
