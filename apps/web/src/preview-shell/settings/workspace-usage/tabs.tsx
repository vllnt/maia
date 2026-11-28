import { Tabs, TabsContent, TabsList, TabsTrigger } from "@vllnt/ui";

import { UsageLines } from "./lines";
import type { Dimension, Measure, UsageData, UsageRange } from "./model";
import { dimensionOf, DIMENSIONS, rowsOf } from "./view";

import { Block, TAB } from "..";

/** The breakdowns as four tabs of one page: by person, Agent, Project and model. */
export const DimensionTabs = ({
  data,
  dimension,
  measure,
  now,
  onDimension,
  range,
}: {
  readonly data: UsageData;
  readonly dimension: Dimension;
  readonly measure: Measure;
  readonly now: number;
  readonly onDimension: (dimension: Dimension) => void;
  readonly range: UsageRange;
}) => (
  <Tabs
    className="space-y-3"
    onValueChange={(value) => {
      onDimension(dimensionOf(value));
    }}
    value={dimension}
  >
    <TabsList className="h-auto bg-transparent p-0">
      {DIMENSIONS.map(({ id, label }) => (
        <TabsTrigger className={TAB} key={id} value={id}>
          {label}
        </TabsTrigger>
      ))}
    </TabsList>
    {DIMENSIONS.map(({ id, label }) => (
      <TabsContent key={id} value={id}>
        <Block title={`By ${label.toLowerCase()}`}>
          <UsageLines
            measure={measure}
            rows={rowsOf(data, { dimension: id, measure, now, range })}
          />
        </Block>
      </TabsContent>
    ))}
  </Tabs>
);
