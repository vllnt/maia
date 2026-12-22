import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Ellipsis } from "lucide-react";

import type { ExecutorKind } from "../..";
import { ExecutorIcon } from "../../executor-icon";

import { isChanged, type PanelExecutor, type PanelView } from "./view";

export type ViewMenuProps = {
  /** The executors the filter offers; none hides the executor choices. */
  readonly executors: readonly PanelExecutor[];
  /** The protocol executor id of each kind (`executorIdsOf`), for its logo. */
  readonly idsOf: ReadonlyMap<ExecutorKind, string>;
  readonly onChange: (view: PanelView) => void;
  readonly view: PanelView;
};

const ITEM =
  "h-8 gap-x-2 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
const LABEL =
  "text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)] text-muted-foreground";

/** The ghost button that opens the menu; a dot on it says a choice made here shapes the list. */
const MenuButton = ({ changed }: { readonly changed: boolean }) => (
  <DropdownMenuTrigger asChild>
    <Button
      aria-label="Group, filter and compact the list"
      className="relative h-8 w-8 shrink-0 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))] md:h-[var(--shell-header-btn)] md:w-[var(--shell-header-btn)]"
      size="icon"
      type="button"
      variant="ghost"
    >
      <Ellipsis
        aria-hidden="true"
        className="h-[18px] w-[18px]"
        strokeWidth={1.5}
      />
      {changed ? (
        <span
          aria-hidden="true"
          className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[oklch(var(--shell-text-primary))]"
        />
      ) : null}
    </Button>
  </DropdownMenuTrigger>
);

/** The grouping a radio value names; anything else falls back to status. */
const groupByOf = (value: string): PanelView["groupBy"] =>
  value === "agent" || value === "branch" || value === "machine"
    ? value
    : "status";

/** Group by: Status, Agent, branch or machine. */
const GroupByChoices = ({
  onChange,
  view,
}: Pick<ViewMenuProps, "onChange" | "view">) => (
  <>
    <DropdownMenuLabel className={LABEL}>Group by</DropdownMenuLabel>
    <DropdownMenuRadioGroup
      onValueChange={(value) => {
        onChange({
          ...view,
          groupBy: groupByOf(value),
        });
      }}
      value={view.groupBy}
    >
      <DropdownMenuRadioItem className={ITEM} value="status">
        Status
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem className={ITEM} value="agent">
        Agent
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem className={ITEM} value="branch">
        Branch
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem className={ITEM} value="machine">
        Machine
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  </>
);

/** Filter: the Sessions that need you or the snoozed ones (one at a time), then one executor (when the frame names them). */
const FilterChoices = ({ executors, idsOf, onChange, view }: ViewMenuProps) => (
  <>
    <DropdownMenuLabel className={LABEL}>Filter</DropdownMenuLabel>
    <DropdownMenuCheckboxItem
      checked={view.needsYou}
      className={ITEM}
      onCheckedChange={(needsYou) => {
        onChange({ ...view, needsYou, snoozed: false });
      }}
    >
      Needs you
    </DropdownMenuCheckboxItem>
    <DropdownMenuCheckboxItem
      checked={view.snoozed}
      className={ITEM}
      onCheckedChange={(snoozed) => {
        onChange({ ...view, needsYou: false, snoozed });
      }}
    >
      Snoozed
    </DropdownMenuCheckboxItem>
    {executors.length === 0 ? null : (
      <DropdownMenuRadioGroup
        onValueChange={(value) => {
          onChange({
            ...view,
            executor:
              executors.find(({ kind }) => kind === value)?.kind ?? "all",
          });
        }}
        value={view.executor}
      >
        <DropdownMenuRadioItem className={ITEM} value="all">
          Every executor
        </DropdownMenuRadioItem>
        {executors.map(({ kind, label }) => (
          <DropdownMenuRadioItem className={ITEM} key={kind} value={kind}>
            <ExecutorIcon
              decorative
              executorId={idsOf.get(kind) ?? ""}
              size={14}
            />
            <span className="truncate">{label}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    )}
  </>
);

/**
 * The panel's one small menu: Group by (Status, Agent or Machine), Filter (Needs you
 * or Snoozed, and one executor) and Compact rows. The list stays quiet until a person
 * opens it.
 */
export const ViewMenu = ({
  executors,
  idsOf,
  onChange,
  view,
}: ViewMenuProps) => (
  <DropdownMenu>
    <MenuButton changed={isChanged(view)} />
    <DropdownMenuContent
      align="end"
      className="w-56 font-[family-name:var(--shell-font-sans)]"
    >
      <GroupByChoices onChange={onChange} view={view} />
      <DropdownMenuSeparator />
      <FilterChoices
        executors={executors}
        idsOf={idsOf}
        onChange={onChange}
        view={view}
      />
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={view.compact}
        className={ITEM}
        onCheckedChange={(compact) => {
          onChange({ ...view, compact });
        }}
      >
        Compact rows
      </DropdownMenuCheckboxItem>
    </DropdownMenuContent>
  </DropdownMenu>
);
