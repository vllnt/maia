import type { Ref } from "react";
import { FlatList, type FlatListProps } from "react-native";

export type VirtualListProps<TItem> = Omit<
  FlatListProps<TItem>,
  "getItemLayout"
> & {
  readonly listRef?: Ref<FlatList<TItem>>;
  /** Every row has this height, so the list can skip measuring. */
  readonly rowHeight: number;
};

// React Native owns windowing: rows near the viewport mount and the rest wait, so a page
// of thousands of rows costs the same as a page of twenty.
export function VirtualList<TItem>({
  listRef,
  rowHeight,
  ...props
}: VirtualListProps<TItem>) {
  return (
    <FlatList
      initialNumToRender={24}
      maxToRenderPerBatch={24}
      ref={listRef}
      windowSize={7}
      {...props}
      getItemLayout={(_data, index) => ({
        index,
        length: rowHeight,
        offset: rowHeight * index,
      })}
    />
  );
}
