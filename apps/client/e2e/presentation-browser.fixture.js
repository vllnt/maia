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
        ],
      }
    : {}),
});
/** @param {string} method @param {Readonly<Record<string, unknown>>} parameters @param {PresentationFixtureResources} data */
const presentationFixtureResult = (method, parameters, data) => {
  const common = presentationFixtureCatalog(method);
  if (method === "presentation.catalog.show") return common;
  return {
    ...common,
    generation: parameters.generation,
    nodeInstanceId: "instance_synthetic",
    viewId: parameters.viewId,
    ...(method === "presentation.project-list.show"
      ? presentationProjectResult(parameters, data)
      : {
          resources: { items: data.items, method: "container.list" },
          spec: presentationFixtureSpec(data.items),
        }),
  };
};
Reflect.set(globalThis, "__PRESENTATION_FIXTURE__", presentationFixtureResult);
