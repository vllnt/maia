const FULL = new Intl.NumberFormat("en-US");
const COMPACT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
  notation: "compact",
});

/** A count in full under 10,000 and compact above: `1,284`, `12.9K`, `4.2M`. */
export const figureText = (value: number): string =>
  Math.abs(value) < 10_000 ? FULL.format(value) : COMPACT.format(value);

/** A count in full, for a table cell or a readout: `12,904`. */
export const fullText = (value: number): string => FULL.format(value);

/** A token count with its unit: `1 token`, `3,412 tokens`, `12.9K tokens`. */
export const tokensText = (value: number): string =>
  `${figureText(value)} ${value === 1 ? "token" : "tokens"}`;

/** A share between 0 and 1 as a whole percent; under 1% but above 0 reads `<1%`. */
export const shareText = (share: number): string => {
  if (share > 0 && share < 0.01) return "<1%";
  return `${String(Math.round(share * 100))}%`;
};
