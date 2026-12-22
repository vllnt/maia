"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import {
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  ChevronRight,
  CircleUser,
  Cpu,
  GitBranch,
  Keyboard,
  Lock,
  type LucideIcon,
  Network,
  Palette,
  ScrollText,
  Server,
} from "lucide-react";

import { ShellLink } from "../../navigation";
import {
  SidebarEmpty,
  SidebarGroup,
  SidebarLink,
  SidebarPanel,
} from "../../rail";
import {
  DEFAULT_SECTION,
  SECTION_GROUPS,
  sectionHref,
  type SectionId,
  sectionOf,
} from "../catalog";
import { CAPS_TEXT, FOCUS, MUTED, ROW_TEXT, SECONDARY } from "../catalog";

import { filterSectionGroups } from "./filter";

const ICONS: Readonly<Record<SectionId, LucideIcon>> = {
  account: CircleUser,
  appearance: Palette,
  clis: Cpu,
  instructions: ScrollText,
  machines: Network,
  node: Server,
  notifications: Bell,
  secrets: Lock,
  shortcuts: Keyboard,
  skills: BookOpen,
  ["source-control"]: GitBranch,
  usage: BarChart3,
  workspace: Building2,
};

const ROW =
  "flex h-11 items-center gap-x-2 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-rail-row-pad-l)]";
const QUIET =
  "hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]";

/**
 * The list of sections as a page, iOS Settings style: on a phone the
 * Settings address shows it and a section is the next page. Wider windows
 * list the sections in the sidebar instead (`SettingsSidebar`).
 */
export const SettingsNav = () => (
  <nav aria-label="Settings sections" className="space-y-4">
    {SECTION_GROUPS.map((group) => (
      <div key={group.id}>
        <p
          className={cn(
            "px-[var(--shell-rail-row-pad-l)] pb-1",
            CAPS_TEXT,
            MUTED,
          )}
          id={`settings-group-${group.id}`}
        >
          {group.title}
        </p>
        <ul
          aria-labelledby={`settings-group-${group.id}`}
          className="space-y-0.5"
        >
          {group.sections.map(({ id, title }) => {
            const Icon = ICONS[id];
            return (
              <li key={id}>
                <ShellLink
                  className={cn(ROW, ROW_TEXT, FOCUS, QUIET, SECONDARY)}
                  href={sectionHref(id)}
                  title={title}
                >
                  <Icon
                    aria-hidden="true"
                    className="size-4 shrink-0"
                    strokeWidth={1.5}
                  />
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0"
                  />
                </ShellLink>
              </li>
            );
          })}
        </ul>
      </div>
    ))}
  </nav>
);

/**
 * The sidebar in Settings: "← Back to app", a filter, then the sections by
 * group with the page's own marked. The bare Settings address shows the
 * default section beside it, so that row is the marked one there.
 */
export const SettingsSidebar = ({
  backHref,
  section,
}: {
  readonly backHref: string;
  /** The address segment under Settings; absent at the Settings address. */
  readonly section?: string;
}) => {
  const [query, setQuery] = useState("");
  const active: SectionId | undefined =
    section === undefined ? DEFAULT_SECTION : sectionOf(section)?.id;
  const groups = filterSectionGroups(SECTION_GROUPS, query);
  return (
    <SidebarPanel
      back={{ href: backHref, label: "Back to app" }}
      filter={{ label: "Filter settings", onChange: setQuery, value: query }}
      label="Settings sections"
    >
      {groups.length === 0 ? (
        <SidebarEmpty>No setting matches “{query.trim()}”.</SidebarEmpty>
      ) : (
        groups.map((group) => (
          <SidebarGroup id={group.id} key={group.id} title={group.title}>
            {group.sections.map(({ id, title }) => (
              <SidebarLink
                current={id === active}
                href={sectionHref(id)}
                icon={ICONS[id]}
                key={id}
                label={title}
              />
            ))}
          </SidebarGroup>
        ))
      )}
    </SidebarPanel>
  );
};
