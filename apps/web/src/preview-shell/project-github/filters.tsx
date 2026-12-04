import { cn } from "@vllnt/ui";

import { PAD_X } from "../dock";
import { Chip, ChoiceRow } from "../workspace-home";

import type { GithubDraft, GithubQuery } from "./model";

const DRAFTS: readonly { readonly id: GithubDraft; readonly label: string }[] =
  [
    { id: "any", label: "Any" },
    { id: "draft", label: "Draft" },
    { id: "ready", label: "Ready" },
  ];

/**
 * What the list shows: pull requests or issues, open or closed, everyone's
 * or the signed-in account's, and for pull requests, drafts or not. Each
 * choice is a chip; a press changes the query at once.
 */
export const GithubFilters = ({
  onChange,
  query,
}: {
  readonly onChange: (query: GithubQuery) => void;
  readonly query: GithubQuery;
}) => (
  <div
    className={cn(
      PAD_X,
      "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 pb-1",
    )}
  >
    <ChoiceRow label="Show">
      <Chip
        label="Pull requests"
        on={query.kind === "pull-requests"}
        onPress={() => {
          onChange({ ...query, kind: "pull-requests" });
        }}
      />
      <Chip
        label="Issues"
        on={query.kind === "issues"}
        onPress={() => {
          onChange({ ...query, kind: "issues" });
        }}
      />
    </ChoiceRow>
    <ChoiceRow label="State">
      <Chip
        label="Open"
        on={query.state === "open"}
        onPress={() => {
          onChange({ ...query, state: "open" });
        }}
      />
      <Chip
        label="Closed"
        on={query.state === "closed"}
        onPress={() => {
          onChange({ ...query, state: "closed" });
        }}
      />
    </ChoiceRow>
    <ChoiceRow label="Author">
      <Chip
        label="Mine"
        on={query.mine}
        onPress={() => {
          onChange({ ...query, mine: !query.mine });
        }}
      />
    </ChoiceRow>
    {query.kind === "pull-requests" ? (
      <ChoiceRow label="Draft">
        {DRAFTS.map(({ id, label }) => (
          <Chip
            key={id}
            label={label}
            on={query.draft === id}
            onPress={() => {
              onChange({ ...query, draft: id });
            }}
          />
        ))}
      </ChoiceRow>
    ) : null}
  </div>
);
