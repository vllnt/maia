import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const maximumNoticeFilesPerComponent = 16;
const maximumNoticeFileBytes = 1024 * 1024;

/** @param {string} packageRoot @returns {ReadonlyArray<string>} */
export const findNoticeFiles = (packageRoot) => {
  const noticeFiles = readdirSync(packageRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /^(?:licen[cs]e|notice)(?:[.-].*)?$/iu.test(entry.name),
    )
    .map((entry) => resolve(packageRoot, entry.name))
    .toSorted((left, right) => left.localeCompare(right));
  if (noticeFiles.length > maximumNoticeFilesPerComponent) {
    throw new Error(`${packageRoot} ships too many root notice files.`);
  }
  const oversizedNotice = noticeFiles.find(
    (noticeFile) => statSync(noticeFile).size > maximumNoticeFileBytes,
  );
  if (oversizedNotice !== undefined) {
    throw new Error(`${oversizedNotice} exceeds the notice-file size bound.`);
  }
  return noticeFiles;
};

/**
 * @param {ReadonlyArray<string>} noticeFiles
 * @param {number} maximumAggregateBytes
 * @returns {ReadonlyMap<string, string>}
 */
export const readNoticeBodies = (noticeFiles, maximumAggregateBytes) => {
  const aggregateBytes = noticeFiles.reduce(
    (total, noticeFile) => total + statSync(noticeFile).size,
    0,
  );
  if (aggregateBytes > maximumAggregateBytes) {
    throw new Error("The notice files exceed their aggregate size bound.");
  }
  return new Map(
    noticeFiles.map((noticeFile) => {
      const body = readFileSync(noticeFile, "utf8").trim();
      if (body === "") {
        throw new Error(`${noticeFile} must contain a license or notice body.`);
      }
      return [noticeFile, body];
    }),
  );
};
