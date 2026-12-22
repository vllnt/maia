import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { pathOf } from "../../../frame";
import { ShellLink } from "../../../navigation";
import { StatusChip } from "../..";
import {
  Block,
  countText,
  Field,
  FieldList,
  FOCUS,
  GapField,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  type SettingsData,
} from "../..";
const ROW_LINK = cn(
  "-mx-2 flex min-w-0 items-center gap-x-3 rounded-[var(--radius-control)] px-2 py-1 hover:bg-[oklch(var(--shell-row-hover))]",
  FOCUS,
);

/**
 * The Projects of the Workspace, as the Node lists them. Each opens its
 * Project settings (instructions, knowledge files, the guard) in the
 * Project page's right panel.
 */
const ProjectsBlock = ({ data }: { readonly data: SettingsData }) => (
  <Block count={data.projects.length} title="Projects">
    <ItemList>
      {data.projects.map(({ id, name }) => (
        <Item key={id}>
          <ShellLink
            className={ROW_LINK}
            href={pathOf({
              kind: "project",
              projectId: id,
              view: "settings",
              workspaceId: data.workspaceId,
            })}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                ROW_TEXT,
                MEDIUM,
                PRIMARY,
              )}
              title={name}
            >
              {name}
            </span>
            <span className={cn("shrink-0", META_TEXT, SECONDARY)}>
              Project settings
            </span>
          </ShellLink>
        </Item>
      ))}
    </ItemList>
  </Block>
);

/**
 * The Workspace of the person: its name, its Projects and the Workspaces
 * they belong to, as the Node lists them (`container.index.list`). Each
 * Workspace opens its own page. Its people are not a read yet, so the page
 * shows none. `found` sits under the Projects: the repositories to add.
 */
export const WorkspaceSection = ({
  data,
  found,
}: {
  readonly data: SettingsData;
  readonly found?: ReactNode;
}) => {
  const current = data.workspaces.find(({ id }) => id === data.workspaceId);
  return (
    <>
      <Block title="This Workspace">
        <FieldList>
          {current === undefined ? (
            <GapField
              label="Name"
              reason="The Node does not report which Workspace this browser works in."
            />
          ) : (
            <Field label="Name">{current.name}</Field>
          )}
          <Field label="Projects">
            {countText(data.projects.length, "Project", "Projects")}
          </Field>
        </FieldList>
      </Block>
      <ProjectsBlock data={data} />
      {found}
      <Block count={data.workspaces.length} title="Workspaces you belong to">
        <ItemList>
          {data.workspaces.map(({ id, name }) => (
            <Item key={id}>
              <ShellLink
                className={ROW_LINK}
                href={pathOf({ kind: "workspace", workspaceId: id })}
              >
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    ROW_TEXT,
                    MEDIUM,
                    PRIMARY,
                  )}
                  title={name}
                >
                  {name}
                </span>
                {id === data.workspaceId ? (
                  <StatusChip tone="off">Current</StatusChip>
                ) : null}
              </ShellLink>
            </Item>
          ))}
        </ItemList>
      </Block>
    </>
  );
};
