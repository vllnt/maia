import { styled, Text, View } from "@tamagui/core";

import { IconButton, semanticLabelProps } from "../atoms";

const PaginationRow = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  gap: "$space2",
  minHeight: "$controlDefault",
  name: "MaiaCollectionPagination",
});

const PageText = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$meta",
  name: "MaiaCollectionPaginationText",
  numberOfLines: 1,
});

/**
 * Previous and next around the visible range and the page position, such as
 * `7–12 of 12` and `2 / 2`. It renders nothing when one page holds all.
 */
export function CollectionPagination({
  label,
  onNext,
  onPrevious,
  page,
  range,
}: {
  /** What the pages divide, for assistive technology: "Sessions pages". */
  readonly label: string;
  /** Absent on the last page. */
  readonly onNext?: () => void;
  /** Absent on the first page. */
  readonly onPrevious?: () => void;
  readonly page: string;
  readonly range: string;
}) {
  if (onNext === undefined && onPrevious === undefined) return null;
  return (
    <PaginationRow role="navigation" {...semanticLabelProps(label)}>
      <IconButton
        disabled={onPrevious === undefined}
        glyph="chevronLeft"
        label="Previous page"
        {...(onPrevious === undefined ? {} : { onPress: onPrevious })}
      />
      <PageText aria-live="polite" role="status">
        {range}
      </PageText>
      <PageText>{page}</PageText>
      <IconButton
        disabled={onNext === undefined}
        glyph="chevronRight"
        label="Next page"
        {...(onNext === undefined ? {} : { onPress: onNext })}
      />
    </PaginationRow>
  );
}
