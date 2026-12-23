/**
 * Measurement constructors shared by the collectors, in the snapshot's
 * `maia.metrics/v1` shapes.
 */

/** @typedef {import("../../snapshot/index.mjs").Measurement} Measurement */

/** @param {string | undefined} subject */
const subjectField = (subject) => (subject === undefined ? {} : { subject });

/**
 * @param {string} metric @param {number} value @param {string} [subject]
 * @returns {Measurement}
 */
export const measured = (metric, value, subject) => ({
  metric,
  ...subjectField(subject),
  value,
});

/**
 * @param {string} metric @param {string} reason @param {string} [subject]
 * @returns {Measurement}
 */
export const unavailable = (metric, reason, subject) => ({
  metric,
  reason,
  status: "unavailable",
  ...subjectField(subject),
});
