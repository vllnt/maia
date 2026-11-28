import { cn, Label } from "@vllnt/ui";

import type { WorkspaceRole } from "../../../people";
import {
  Block,
  CAPS_TEXT,
  FOCUS,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  SELECT,
} from "../..";

import { type Grants, holdersLines, isGranted, isLocked } from "./grants";
import { PERMISSION_GROUPS, type PermissionGroup } from "./permissions";

import { type Member, ROLE_LABEL, ROLE_SENTENCE, roleOf, ROLES } from "..";

const CHECK = cn(
  "size-4 shrink-0 cursor-pointer accent-[oklch(var(--shell-text-primary))] dark:[color-scheme:dark] disabled:cursor-not-allowed disabled:opacity-60",
  FOCUS,
);

type Toggle = (permissionId: string) => void;

const RolePicker = ({
  members,
  onRole,
  role,
}: {
  readonly members: readonly Member[];
  readonly onRole: (role: WorkspaceRole) => void;
  readonly role: WorkspaceRole;
}) => (
  <div className="space-y-1.5">
    <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor="permissions-role">
      Role
    </Label>
    <div>
      <select
        aria-describedby="permissions-role-note"
        className={SELECT}
        id="permissions-role"
        onChange={(event) => {
          const next = roleOf(event.target.value);
          if (next !== undefined) onRole(next);
        }}
        value={role}
      >
        {ROLES.map((option) => (
          <option key={option} value={option}>
            {ROLE_LABEL[option]}
          </option>
        ))}
      </select>
    </div>
    <p className={cn(META_TEXT, MUTED)} id="permissions-role-note">
      {ROLE_SENTENCE[role]} Held by {holdersLines(role, members).join(", ")}.
    </p>
  </div>
);

const GroupRows = ({
  grants,
  group,
  onToggle,
  role,
}: {
  readonly grants: Grants;
  readonly group: PermissionGroup;
  readonly onToggle: Toggle;
  readonly role: WorkspaceRole;
}) => (
  <div aria-labelledby={`permissions-${group.id}`} role="group">
    <p
      className={cn("px-1 pb-1", CAPS_TEXT, SECONDARY)}
      id={`permissions-${group.id}`}
    >
      {group.title}
    </p>
    <ItemList>
      {group.permissions.map((permission) => (
        <Item key={permission.id}>
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className={cn("min-w-0 break-words", ROW_TEXT, PRIMARY)}>
              {permission.label}
            </span>
            <input
              checked={isGranted(grants, role, permission.id)}
              className={CHECK}
              disabled={isLocked(role)}
              onChange={() => {
                onToggle(permission.id);
              }}
              type="checkbox"
            />
          </label>
        </Item>
      ))}
    </ItemList>
  </div>
);

/**
 * The permissions of one role: pick the role, then a checkbox for each thing
 * it may do, grouped by area. One column, so it fits a narrow pane.
 */
export const PermissionList = ({
  grants,
  members,
  onRole,
  onToggle,
  role,
}: {
  readonly grants: Grants;
  readonly members: readonly Member[];
  readonly onRole: (role: WorkspaceRole) => void;
  readonly onToggle: Toggle;
  readonly role: WorkspaceRole;
}) => (
  <Block title="Permissions">
    <RolePicker members={members} onRole={onRole} role={role} />
    {isLocked(role) ? (
      <p className={cn(META_TEXT, MUTED)}>
        The owner role always holds every permission.
      </p>
    ) : null}
    <div className="space-y-4">
      {PERMISSION_GROUPS.map((group) => (
        <GroupRows
          grants={grants}
          group={group}
          key={group.id}
          onToggle={onToggle}
          role={role}
        />
      ))}
    </div>
  </Block>
);
