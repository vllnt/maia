"use client";

import { useState } from "react";

import type { Member } from "../access";
import { ExportButton, Segmented } from "../report";

import { DailyChart } from "./chart";
import { LimitBlock } from "./limit";
import type { Dimension, Measure, UsageData, UsageRange } from "./model";
import { DimensionTabs } from "./tabs";
import {
  limitOf,
  measureOf,
  MEASURES,
  peakText,
  rangeOf,
  RANGES,
  rowsOf,
  seatsText,
  seriesOf,
  usageRows,
} from "./view";

import { Notice } from "..";

const NOTE =
  "The Node meters Provider use per Session and does not group it by person, Agent, Project or model yet. A credit is an invented unit, not money.";

/** What the Workspace used: the month against its limit, a chart per day, and four breakdowns with an export. */
export const UsageSection = ({
  members: MEMBERS,
  now: NOW,
  usage: USAGE,
}: {
  readonly members: readonly Member[];
  /** The clock the ranges count back from, in milliseconds. */
  readonly now: number;
  readonly usage: UsageData;
}) => {
  const [range, setRange] = useState<UsageRange>("30d");
  const [measure, setMeasure] = useState<Measure>("cost");
  const [dimension, setDimension] = useState<Dimension>("person");
  const values = seriesOf(USAGE, { measure, now: NOW, range });
  const rows = rowsOf(USAGE, { dimension, measure, now: NOW, range });
  const unit = measure === "cost" ? "Cost" : "Sessions";
  return (
    <>
      <Notice>{NOTE}</Notice>
      <LimitBlock limit={limitOf(USAGE, NOW)} seats={seatsText(MEMBERS)} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="Range"
          onChange={(value) => {
            setRange(rangeOf(value));
          }}
          options={RANGES.map(({ id, label }) => ({ label, value: id }))}
          value={range}
        />
        <Segmented
          label="Measure"
          onChange={(value) => {
            setMeasure(measureOf(value));
          }}
          options={MEASURES.map(({ id, label }) => ({ label, value: id }))}
          value={measure}
        />
        <ExportButton
          filename={`usage-${dimension}-${range}.csv`}
          rows={usageRows(rows, dimension)}
        />
      </div>
      <DailyChart
        caption={`${unit} per day, ${String(values.length)} days to today. ${peakText(values, { measure, now: NOW })}.`}
        title={`${unit} per day`}
        values={values}
      />
      <DimensionTabs
        data={USAGE}
        dimension={dimension}
        measure={measure}
        now={NOW}
        onDimension={setDimension}
        range={range}
      />
    </>
  );
};
