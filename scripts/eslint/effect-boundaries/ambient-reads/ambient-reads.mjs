import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  bindingScopes,
  importBindings,
  isGlobalObject,
  nodesOf,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax.mjs").BindingScopes} BindingScopes
 * @typedef {import("../syntax/syntax.mjs").ImportBinding} ImportBinding
 * @typedef {Readonly<{ imports: ReadonlyMap<string, ImportBinding>; scopes: BindingScopes }>} Names
 */

const processModules = new Set(["node:process", "process"]);
const cryptoModules = new Set(["crypto", "node:crypto"]);

/** The binding imports one of `imported` from one of `modules`. @param {ImportBinding | undefined} binding @param {ReadonlySet<string>} modules @param {ReadonlyArray<string>} imported */
const importsFrom = (binding, modules, imported) =>
  binding !== undefined &&
  modules.has(binding.module) &&
  imported.includes(binding.imported);

/** A module object bound by `import x from` or `import * as x from`. @param {ts.Node} node @param {ReadonlySet<string>} modules @param {Names} names */
const isModuleObject = (node, modules, { imports }) =>
  ts.isIdentifier(node) &&
  importsFrom(imports.get(node.text), modules, ["*", "default"]);

/** `object.method(...)` on the global `object`. @param {ts.Node} node @param {readonly [string, string]} member @param {Names} names */
const isGlobalCall = (node, [object, method], { scopes }) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === method &&
  isGlobalObject(node.expression.expression, object, scopes);

/** The global process or the node:process module. @param {ts.Node} node @param {Names} names */
const isProcess = (node, names) =>
  isGlobalObject(node, "process", names.scopes) ||
  isModuleObject(node, processModules, names);

/** `process.env`, `import { env } from "node:process"` or `const { env } = process`. @param {ts.Node} node @param {Names} names */
const isEnvironmentRead = (node, names) => {
  if (ts.isPropertyAccessExpression(node))
    return node.name.text === "env" && isProcess(node.expression, names);
  if (ts.isImportSpecifier(node))
    return importsFrom(names.imports.get(node.name.text), processModules, [
      "env",
    ]);
  return (
    ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText() === "env" &&
    ts.isVariableDeclaration(node.parent.parent) &&
    node.parent.parent.initializer !== undefined &&
    isProcess(node.parent.parent.initializer, names)
  );
};

/** `crypto` (Web Crypto), `globalThis.crypto`, node:crypto or its `webcrypto`. @param {ts.Expression} object @param {Names} names */
const isCryptoObject = (object, names) =>
  isGlobalObject(object, "crypto", names.scopes) ||
  isModuleObject(object, cryptoModules, names) ||
  (ts.isIdentifier(object) &&
    importsFrom(names.imports.get(object.text), cryptoModules, [
      "webcrypto",
    ])) ||
  (ts.isPropertyAccessExpression(object) &&
    object.name.text === "webcrypto" &&
    isModuleObject(object.expression, cryptoModules, names));

/** `randomUUID()` imported from node:crypto, or `crypto.randomUUID()`. @param {ts.Node} node @param {Names} names */
const isRandomUuid = (node, names) => {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee))
    return importsFrom(names.imports.get(callee.text), cryptoModules, [
      "randomUUID",
    ]);
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "randomUUID" &&
    isCryptoObject(callee.expression, names)
  );
};

/** `Date.now()`, `Date()` or an argument-less `new Date()`. @param {ts.Node} node @param {Names} names */
const isClockRead = (node, names) =>
  isGlobalCall(node, ["Date", "now"], names) ||
  ((ts.isNewExpression(node) || ts.isCallExpression(node)) &&
    isGlobalObject(node.expression, "Date", names.scopes) &&
    (node.arguments?.length ?? 0) === 0);

/**
 * @param {ts.Node} node @param {Names} names
 * @returns {string | undefined}
 */
const classify = (node, names) => {
  if (isEnvironmentRead(node, names)) return "processEnv";
  if (isGlobalCall(node, ["JSON", "parse"], names)) return "jsonParse";
  if (isClockRead(node, names)) return "clock";
  if (isGlobalCall(node, ["Math", "random"], names)) return "random";
  return isRandomUuid(node, names) ? "uuid" : undefined;
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const names = { imports: importBindings(tree), scopes: bindingScopes(tree) };
  return nodesOf(tree).flatMap((node) => {
    const messageId = classify(node, names);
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
    uuid: `Create identifiers through the SecureRandom service (random.uuidV4()) or a package IdGenerator service, not randomUUID (${effectLink("ambientReads")}).`,
  },
  name: "ambient-reads",
});
