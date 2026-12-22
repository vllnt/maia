"use client";

import { ShellRedirect } from "../../../navigation";
import {
  ActionRow,
  Block,
  Field,
  FieldList,
  LinkButton,
  type MovedTo,
  sectionHref,
  type SettingsData,
  useSettingsData,
} from "../..";
import { LoadingState } from "../../states";

import { type LinkSectionId, linkView } from "./link-view";

/**
 * A section whose screen already works: the count the screen's list gives
 * and the way to it. This section edits nothing; the screen does.
 */
export const LinkSection = ({
  data,
  id,
}: {
  readonly data: SettingsData;
  readonly id: LinkSectionId;
}) => {
  const view = linkView(id, data.counts, data.workspaceId);
  return (
    <Block title="Overview">
      {view.summary === undefined ? null : (
        <FieldList>
          <Field label="In this Workspace">{view.summary}</Field>
        </FieldList>
      )}
      <ActionRow detail={view.lead} title="Open the screen">
        <LinkButton href={view.href}>{view.action}</LinkButton>
      </ActionRow>
    </Block>
  );
};

/**
 * An old section's address: it moves on to the section that took the
 * capability over, or to the Workspace screen the section linked to once
 * the page knows the Workspace. Back skips the old address.
 */
export const MovedSection = ({ to }: { readonly to: MovedTo }) => {
  const data = useSettingsData();
  if ("section" in to) return <ShellRedirect href={sectionHref(to.section)} />;
  return data === undefined ? (
    <LoadingState label="Opening the screen" />
  ) : (
    <ShellRedirect
      href={linkView(to.screen, data.counts, data.workspaceId).href}
    />
  );
};
