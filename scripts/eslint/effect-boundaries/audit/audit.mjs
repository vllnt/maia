import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { isDirectRun } from "../../../dev/environment.mjs";
import {
  checkRulesetBaseline,
  describeSourceFile,
  repositoryRoot,
  runRulesetPrune,
} from "../../source-organization/index.mjs";
import { effectBoundariesRuleset, effectRules } from "../plugin/index.mjs";
import { effectBoundariesPolicy, effectLink } from "../policy/index.mjs";
import { isApplicationSource, parseSyntax } from "../syntax/index.mjs";

const policyFile = "scripts/eslint/effect-boundaries/policy/policy.mjs";

/** Every `rule/messageId` capability the rules can report. */
export const effectCapabilities = new Set(
  effectRules.flatMap((rule) =>
    Object.keys(rule.messages).map((messageId) => `${rule.name}/${messageId}`),
  ),
);

/** Capabilities the file uses before any allowance. @param {string} root @param {string} file */
const usedCapabilities = (root, file) => {
  const source = describeSourceFile(resolve(root, file));
  if (!source || !isApplicationSource(source)) return;
  const text = readFileSync(resolve(root, file), "utf8");
  const tree = parseSyntax(source.filename, text);
  return new Set(
    effectRules.flatMap((rule) =>
      rule
        .inspect({ source, text, tree })
        .map(({ messageId }) => `${rule.name}/${messageId}`),
    ),
  );
};

/**
 * @param {string} root @param {import("../policy/policy.mjs").BoundaryAdapter} entry @param {string} file
 * @returns {ReadonlyArray<string>}
 */
const auditAllowance = (root, { adapter, allows }, file) => {
  const unknown = allows.filter(
    (capability) => !effectCapabilities.has(capability),
  );
  if (unknown.length > 0)
    return [`${policyFile}: ${adapter} allows unknown ${unknown.join(", ")}`];
  if (!existsSync(resolve(root, file)))
    return [`${policyFile}: ${adapter} lists ${file}, which does not exist`];
  const used = usedCapabilities(root, file);
  if (used === undefined)
    return [
      `${policyFile}: ${adapter} lists ${file}, which is not application source`,
    ];
  return allows
    .filter((capability) => !used.has(capability))
    .map(
      (capability) =>
        `${policyFile}: ${file} no longer uses ${capability}; remove that ${adapter} allowance, because the allow-list only shrinks (${effectLink("adapters")})`,
    );
};

/**
 * Allow-list findings: unknown capabilities, missing or non-application
 * files and allowances a file no longer uses.
 * @param {string} [root]
 * @param {ReadonlyArray<import("../policy/policy.mjs").BoundaryAdapter>} [adapters]
 */
export const auditAllowList = (
  root = repositoryRoot,
  adapters = effectBoundariesPolicy.boundaryAdapters,
) =>
  adapters.flatMap((entry) =>
    entry.files.flatMap((file) => auditAllowance(root, entry, file)),
  );

/**
 * The repository gate behind lint-policy and the tooling test: the tree must
 * match the ledger, which never grows, and each file must still use every
 * allowance it holds.
 * @param {Readonly<{ paths?: ReadonlyArray<string>; root?: string }>} [options]
 */
export const checkEffectBoundaries = (options = {}) => {
  const result = checkRulesetBaseline(effectBoundariesRuleset, options);
  return {
    ...result,
    findings: [...result.findings, ...auditAllowList(options.root)],
  };
};

if (isDirectRun(import.meta.url))
  runRulesetPrune(
    effectBoundariesRuleset,
    "Usage: node scripts/eslint/effect-boundaries/audit/audit.mjs --prune",
  );
