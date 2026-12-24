import {
  answerFailures,
  deliveryFailures,
  identityFailures,
  receiptFailures,
} from "./answer-failures.mjs";
import { changed, ID, literally, resultOf, withResult } from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Connection} Connection
 * @typedef {import("./fixture.mjs").Result} Result
 */

const CREATE = "connection.gateway.create";
const CREATED = "the first maia login gateway";
const REPLAYED = "maia login gateway again with the same command ID";
const REFERENCED = "maia login gateway with --api-key-env";
const CREATE_ID = String(resultOf("created").commandId);

/** The first creation's failures. @type {ReadonlyArray<Failure>} */
const createdFailures = [
  ...answerFailures("created", CREATED),
  ...identityFailures("created", { name: "gw", what: CREATED }),
  [
    literally(
      `${CREATED} recorded base URL https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("created", (result) => {
      result.connection.gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
  [
    literally(`${CREATED} left gw disabled, not enabled`),
    [],
    withResult("created", (result) => {
      result.connection.state = "disabled";
    }),
  ],
  ...deliveryFailures("created", {
    custody: "stored",
    delivery: "new",
    what: CREATED,
  }),
  ...receiptFailures("created", {
    commandId: CREATE_ID,
    method: CREATE,
    revision: "1",
    what: CREATED,
  }),
];

/** The replay's failures. @type {ReadonlyArray<Failure>} */
const replayedFailures = [
  ...answerFailures("replayed", REPLAYED),
  ...identityFailures("replayed", { id: ID, name: "gw", what: REPLAYED }),
  ...deliveryFailures("replayed", {
    custody: "kept",
    delivery: "duplicate",
    what: REPLAYED,
  }),
  ...receiptFailures("replayed", {
    commandId: CREATE_ID,
    method: CREATE,
    revision: "1",
    what: REPLAYED,
  }),
];

/** The second account's failures. @type {ReadonlyArray<Failure>} */
const referencedFailures = [
  ...answerFailures("referenced", REFERENCED),
  ...identityFailures("referenced", { name: "team-b", what: REFERENCED }),
  [
    literally(
      `${REFERENCED} recorded base URL http://other.example.com, not https://gateway.example.com`,
    ),
    [],
    withResult("referenced", (result) => {
      result.connection.gateway.baseUrl = "http://other.example.com";
    }),
  ],
  [
    literally(
      `${REFERENCED} shows key variable undefined, not MAIA_GATEWAY_API_KEY_TEAM_B`,
    ),
    [],
    withResult("referenced", (result) =>
      Reflect.deleteProperty(result.connection.gateway, "keyEnv"),
    ),
  ],
  ...deliveryFailures("referenced", {
    custody: "referenced",
    delivery: "new",
    what: REFERENCED,
  }),
  ...receiptFailures("referenced", {
    commandId: String(resultOf("referenced").commandId),
    method: CREATE,
    revision: "1",
    what: REFERENCED,
  }),
];

const LISTED = "maia connection list";
const SHOWN = "maia connection show gw";
const MODELS = "maia connection models list --connection gw";

/** The item named `name` in a list result. @param {Result} result @param {string} name @returns {Connection} */
const item = (result, name) =>
  result.items.find((each) => each.name === name) ?? { gateway: {} };

/** The list's failures. @type {ReadonlyArray<Failure>} */
const listedFailures = [
  ...answerFailures("listed", LISTED),
  [
    literally(`${LISTED} holds 0 Connections named gw, not one`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").name = "other";
    }),
  ],
  [
    literally(`${LISTED} holds 2 Connections named gw, not one`),
    [],
    withResult("listed", (result) => {
      item(result, "team-b").name = "gw";
    }),
  ],
  [
    literally(`${LISTED} holds gw as another Connection than the one created`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").connectionId = "connection_other";
    }),
  ],
  [
    literally(`${LISTED} holds gw as another Connection than the one created`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").connectionId = "";
    }),
  ],
  [
    literally(
      `${LISTED} shows gw's base URL as https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("listed", (result) => {
      item(result, "gw").gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
  [
    literally(`${LISTED} shows team-b's key variable as undefined`),
    [],
    withResult("listed", (result) =>
      Reflect.deleteProperty(item(result, "team-b").gateway, "keyEnv"),
    ),
  ],
];

/** The show's failures. @type {ReadonlyArray<Failure>} */
const shownFailures = [
  ...answerFailures("shown", SHOWN),
  ...identityFailures("shown", { id: ID, name: "gw", what: SHOWN }),
  [
    literally(
      `${SHOWN} shows the base URL as https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("shown", (result) => {
      result.connection.gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
];

const NO_MODELS = "the record names no models the stand-in gateway served";

/** The record with the models the stand-in served replaced. @param {unknown} served */
const withServed = (served) =>
  changed((run) => {
    run.gateway.served = served;
  });

/** The models read's failures. @type {ReadonlyArray<Failure>} */
const modelsFailures = [
  ...answerFailures("models", MODELS),
  [
    literally(
      `${MODELS} listed the models of Connection connection_other, not gw's`,
    ),
    [],
    withResult("models", (result) => {
      result.connectionId = "connection_other";
    }),
  ],
  [
    literally(`${MODELS} listed ["fake-model-a"], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [{ id: "fake-model-a" }];
    }),
  ],
  [
    literally(`${MODELS} listed [], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [];
    }),
  ],
  [
    literally(`${MODELS} listed [null,null], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [{}, {}];
    }),
  ],
  [literally(NO_MODELS), [], withServed([])],
  [literally(NO_MODELS), [], withServed([undefined])],
  [literally(NO_MODELS), [], withServed([""])],
  [
    literally(NO_MODELS),
    [],
    changed((run) => Reflect.deleteProperty(run.gateway, "served")),
  ],
];

const NO_BEARER =
  "the stand-in gateway saw no GET /v1/models with the key as a bearer token";

/** The stand-in's request log with its one request's fields replaced. @param {Record<string, unknown>} fields */
const withRequest = (fields) =>
  changed((run) => {
    run.gateway.requests = run.gateway.requests.map((each) => ({
      ...each,
      ...fields,
    }));
  });

/** The stand-in's log with `requests` before its own. @param {ReadonlyArray<Record<string, unknown>>} requests */
const withEarlier = (requests) =>
  changed((run) => {
    run.gateway.requests = [...requests, ...run.gateway.requests];
  });

/** The stand-in's log failures. @type {ReadonlyArray<Failure>} */
const bearerFailures = [
  [literally(NO_BEARER), [], withRequest({ keyMatched: false })],
  [literally(NO_BEARER), [], withRequest({ scheme: "Basic" })],
  [literally(NO_BEARER), [], withRequest({ path: "/models" })],
  [literally(NO_BEARER), [], withRequest({ method: "POST" })],
  [
    literally(
      "the stand-in gateway saw 3 requests, where the models read is the one it may see",
    ),
    [],
    withEarlier([
      { keyMatched: false, method: "POST", path: "/v1/models", scheme: "" },
      { keyMatched: false, method: "GET", path: "/v1/models", scheme: "Basic" },
    ]),
  ],
  [
    literally(
      "the stand-in gateway saw 2 requests, where the models read is the one it may see",
    ),
    [],
    withEarlier([
      { keyMatched: true, method: "GET", path: "/v1/models", scheme: "Bearer" },
    ]),
  ],
  [
    literally("the stand-in gateway recorded no request"),
    [],
    changed((run) => {
      run.gateway.requests = [];
    }),
  ],
  [
    literally("the stand-in gateway recorded no request"),
    [],
    changed((run) => Reflect.deleteProperty(run.gateway, "requests")),
  ],
];

export {
  bearerFailures,
  createdFailures,
  item,
  listedFailures,
  modelsFailures,
  referencedFailures,
  replayedFailures,
  shownFailures,
};
