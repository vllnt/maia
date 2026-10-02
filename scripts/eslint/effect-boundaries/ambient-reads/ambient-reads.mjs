import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  importBindings,
  isIdentifierNamed,
  isMemberOf,
  nodesOf,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 * @typedef {import("../syntax/syntax.mjs").ImportBinding} ImportBinding
 */

const processModules = new Set(["node:process", "process"]);
const cryptoModules = new Set(["crypto", "node:crypto"]);

/** @param {ts.Node} node @param {string} object @param {string} method */
const isMethodCall = (node, object, method) =>
  ts.isCallExpression(node) && isMemberOf(node.expression, object, method);

/** The binding imports `imported` from one of `modules`. @param {ImportBinding | undefined} binding @param {ReadonlySet<string>} modules @param {string} imported */
const importsFrom = (binding, modules, imported) =>
  binding !== undefined &&
  modules.has(binding.module) &&
  binding.imported === imported;

/** `crypto`, `globalThis.crypto`, `crypto.webcrypto` or a node:crypto namespace. @param {ts.Expression} object @param {ReadonlyMap<string, ImportBinding>} imports */
const isCryptoObject = (object, imports) =>
  ts.isIdentifier(object)
    ? object.text === "crypto" ||
      importsFrom(imports.get(object.text), cryptoModules, "*") ||
      importsFrom(imports.get(object.text), cryptoModules, "default")
    : ts.isPropertyAccessExpression(object) &&
      ["crypto", "webcrypto"].includes(object.name.text);

/** `randomUUID()` imported from node:crypto, or `crypto.randomUUID()`. @param {ts.Node} node @param {ReadonlyMap<string, ImportBinding>} imports */
const isRandomUuid = (node, imports) => {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee))
    return importsFrom(imports.get(callee.text), cryptoModules, "randomUUID");
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "randomUUID" &&
    isCryptoObject(callee.expression, imports)
  );
};

/** `process.env`, also through globalThis. @param {ts.Node} node */
const isProcessEnvironment = (node) => isMemberOf(node, "process", "env");

/** `import { env } from "node:process"`. @param {ts.Node} node @param {ReadonlyMap<string, ImportBinding>} imports */
const isEnvironmentImport = (node, imports) =>
  ts.isImportSpecifier(node) &&
  importsFrom(imports.get(node.name.text), processModules, "env");

/**
 * @param {ts.Node} node @param {ReadonlyMap<string, ImportBinding>} imports
 * @returns {string | undefined}
 */
const classify = (node, imports) => {
  if (isProcessEnvironment(node) || isEnvironmentImport(node, imports))
    return "processEnv";
  if (isMethodCall(node, "JSON", "parse")) return "jsonParse";
  if (
    isMethodCall(node, "Date", "now") ||
    (ts.isNewExpression(node) &&
      isIdentifierNamed(node.expression, "Date") &&
      (node.arguments?.length ?? 0) === 0)
  )
    return "clock";
  if (isMethodCall(node, "Math", "random")) return "random";
  return isRandomUuid(node, imports) ? "uuid" : undefined;
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const imports = importBindings(tree);
  return nodesOf(tree).flatMap((node) => {
    const messageId = classify(node, imports);
    return messageId === undefined ? [] : [reportAt(tree, node, messageId)];
  });
};

export const ambientReads = applicationRule({
  description:
    "Application code reads configuration, JSON, time and randomness through Effect services, so tests and layers control them.",
  inspect,
  messages: {
    clock: `Read time from Clock (Clock.currentTimeMillis) or DateTime.now, so TestClock controls it in tests (${effectLink("ambientReads")}).`,
    jsonParse: `Decode JSON with Schema.decodeUnknownEffect(Schema.fromJsonString(schema)), not JSON.parse, so malformed input is a typed failure (${effectLink("ambientReads")}).`,
    processEnv: `Read configuration through Config with a ConfigProvider layer, not process.env; tests provide a ConfigProvider instead of setting variables (${effectLink("ambientReads")}).`,
    random: `Draw random numbers from Random (Random.next, Random.nextIntBetween), so tests can seed them (${effectLink("ambientReads")}).`,
    uuid: `Create identifiers through the Crypto service (crypto.randomUUIDv4) or a package IdGenerator service, not randomUUID (${effectLink("ambientReads")}).`,
  },
  name: "ambient-reads",
});
