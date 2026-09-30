/** @typedef {{ id: string; revision: string }} PresentationFixtureResource */
/** @typedef {{ items: readonly PresentationFixtureResource[]; projects?: readonly PresentationFixtureResource[] }} PresentationFixtureResources */
/** @param {readonly PresentationFixtureResource[]} items */
const presentationFixtureSpec = (items) => ({
  elements: {
    directory: {
      children: items.map((_, index) => `workspace_${String(index)}`),
      props: {},
      type: "WorkspaceDirectory",
    },
    ...Object.fromEntries(
      items.map((item, index) => [
        `workspace_${String(index)}`,
        {
          children: [],
          props: { containerId: item.id, revision: item.revision },
          type: "WorkspaceReference",
        },
      ]),
    ),
  },
  root: "directory",
});
/** @param {PresentationFixtureResource} container @param {readonly PresentationFixtureResource[]} projects */
const presentationProjectSpec = (container, projects) => ({
  elements: {
    projects: {
      children: projects.map((_, index) => `project_${String(index)}`),
      props: { containerId: container.id, revision: container.revision },
      type: "ProjectList",
    },
    ...Object.fromEntries(
      projects.map((project, index) => [
        `project_${String(index)}`,
        {
          children: [],
          props: { projectId: project.id, revision: project.revision },
          type: "ProjectReference",
        },
      ]),
    ),
  },
  root: "projects",
});
/** @param {Readonly<Record<string, unknown>>} parameters @param {PresentationFixtureResources} data */
const presentationProjectResult = (parameters, { items, projects = [] }) => {
  const page = /** @type {{afterCursor?: string}} */ (parameters.page);
  const container = items[0];
  if (container === undefined)
    throw new Error("Project fixture requires a parent");
  return {
    ...(page.afterCursor === undefined
      ? {}
      : { membershipCursor: page.afterCursor }),
    resources: { container, method: "container.show", projects },
    spec: presentationProjectSpec(container, projects),
  };
};
/** @param {PresentationFixtureResource} item @param {number} index */
const sessionReference = (item, index) => [
  `session_${String(index)}`,
  {
    children: [],
    props: { revision: item.revision, sessionId: item.id },
    type: "SessionReference",
  },
];
/** Fixture Sessions have no live runtime. @param {PresentationFixtureResources} data */
const sessionObservations = (data) => ({
  items: data.items.map((item) => ({ sessionId: item.id })),
  observedAt: "2026-09-20T00:00:05.000Z",
  stallAfterSeconds: 180,
});
/** @param {Readonly<Record<string, unknown>>} parameters @param {PresentationFixtureResources} data */
const presentationSessionResult = (parameters, data) => {
  const target =
    /** @type {{containerId: string; containerRevision: string; projectId: string; projectRevision: string}} */ (
      parameters.target
    );
  return {
    observations: sessionObservations(data),
    resources: { items: data.items, method: "session.list" },
    spec: {
      elements: {
        sessions: {
          children: data.items.map((_, index) => `session_${String(index)}`),
          props: {
            containerId: target.containerId,
            containerRevision: target.containerRevision,
            projectId: target.projectId,
            projectRevision: target.projectRevision,
          },
          type: "SessionList",
        },
        ...Object.fromEntries(data.items.map(sessionReference)),
      },
      root: "sessions",
    },
    target,
  };
};
/** @param {string} method */
const presentationFixtureCatalog = (method) => ({
  .../** @type {{catalogDigest: string; catalogVersion: string}} */ (
    Reflect.get(globalThis, "__PRESENTATION_CATALOG__")
  ),
  authority: "operator-local",
  method,
  releaseQualified: false,
  ...(method === "presentation.catalog.show"
    ? {
        actions: [],
        components: [
          "WorkspaceDirectory",
          "WorkspaceReference",
          "ProjectList",
          "ProjectReference",
          "SessionList",
          "SessionReference",
        ],
      }
    : {}),
});
/** @param {string} method @param {Readonly<Record<string, unknown>>} parameters @param {PresentationFixtureResources} data */
const presentationFixtureResult = (method, parameters, data) => {
  const common = presentationFixtureCatalog(method);
  if (method === "presentation.catalog.show") return common;
  let profile;
  if (method === "presentation.project-list.show")
    profile = presentationProjectResult(parameters, data);
  else if (method === "presentation.session-list.show")
    profile = presentationSessionResult(parameters, data);
  else
    profile = {
      resources: { items: data.items, method: "container.list" },
      spec: presentationFixtureSpec(data.items),
    };
  return {
    ...common,
    generation: parameters.generation,
    nodeInstanceId: "instance_synthetic",
    viewId: parameters.viewId,
    ...profile,
  };
};
Reflect.set(globalThis, "__PRESENTATION_FIXTURE__", presentationFixtureResult);
