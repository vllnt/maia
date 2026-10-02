import type { PortfolioListPage } from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../../ui/atoms";
import { Button, InputField, semanticLabelProps } from "../../../ui/atoms";

function Pager({
  filter,
  onPage,
  page,
}: {
  readonly filter: string;
  readonly onPage: (page: number) => void;
  readonly page: PortfolioListPage;
}) {
  const count = `${String(page.total)} Sessions · page ${String(page.page + 1)} of ${String(page.pageCount)}`;
  return (
    <>
      <Text
        {...semanticLabelProps(
          `Session count: ${count}${filter === "" ? "" : ` matching “${filter}”`}`,
        )}
        color="$mutedForeground"
        flex={1}
        fontSize="$caption"
        role="status"
      >
        {count}
      </Text>
      <Button
        disabled={page.page === 0}
        onPress={() => {
          onPage(page.page - 1);
        }}
        size="compact"
        variant="ghost"
      >
        Previous page
      </Button>
      <Button
        disabled={page.page + 1 >= page.pageCount}
        onPress={() => {
          onPage(page.page + 1);
        }}
        size="compact"
        variant="ghost"
      >
        Next page
      </Button>
    </>
  );
}

/** Filter text, the narrowed scope and paging for the all-Sessions view. */
export function PortfolioControls({
  filterRef,
  onClearScope,
  onFilter,
  onPage,
  page,
  scope,
  text,
}: {
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly onClearScope: () => void;
  readonly onFilter: (text: string) => void;
  readonly onPage: (page: number) => void;
  readonly page: PortfolioListPage;
  readonly scope?: string;
  readonly text: string;
}) {
  return (
    <View gap="$space1">
      <InputField
        {...semanticLabelProps("Filter Sessions")}
        inputRef={filterRef}
        onChangeText={onFilter}
        placeholder="Filter by Project, Workspace, state or ID ( / )"
        value={text}
      />
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        {scope === undefined ? undefined : (
          <Button onPress={onClearScope} size="compact" variant="secondary">
            {`Scope: ${scope} (clear)`}
          </Button>
        )}
        <Pager filter={text} onPage={onPage} page={page} />
      </View>
    </View>
  );
}
