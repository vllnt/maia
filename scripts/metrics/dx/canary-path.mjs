/**
 * The local-canary path: the build, pack and verify steps of the release
 * workflow (`.github/workflows/publish.yml`) that the recorded-canary command
 * (`canary.mjs`) times on one host. Each step runs its `script` under
 * `bash -e` with `VERSION`, `ARTIFACTS` and `PROCESS_HOST` set, as the
 * workflow does, and `UNIT`, the name of the run's unit for the lifecycle
 * check. `canary-path.test.mjs` compares this list with the workflow, whole
 * script for whole script: a step names each workflow step it stands for in
 * `mirrors`, with the script the workflow runs there when that differs from
 * the step's own. Every other `run` step of those jobs is in `leftOut` with its
 * reason, and every other job in `leftOutJobs`.
 *
 * @typedef {Readonly<{ job: string; script?: string; step: string }>} Mirrored
 * @typedef {Readonly<{ environment?: ReadonlyArray<string>; mirrors: ReadonlyArray<Mirrored>; name: string; script: string }>} CanaryStep
 */

const processHost = "services/node/dist/bin/maia-process-host-linux-x64";
const compile = `node services/node/scripts/build-linux-process-host.mjs --output ${processHost}`;
const delegated =
  "-p Delegate=yes -p DelegateSubgroup=node -p RuntimeMaxSec=600";
const unitPlace =
  '"--working-directory=$PWD" "--setenv=PATH=$PATH" "--setenv=HOME=$HOME"';
const lifecycle =
  '"$(command -v node)" scripts/release/installed-lifecycle.mjs --version "$VERSION" --directory "$ARTIFACTS" --lifecycle';
const lifecycleStep = "Install the tarballs and run the Node lifecycle";
/** The workflow's lifecycle run: a system unit of the runner's user, which gets the job's values by name. */
const workflowLifecycle = `sudo systemd-run --quiet --wait --collect --pipe "--uid=$(id -u)" "--gid=$(id -g)" ${delegated} ${unitPlace} --setenv=CI=true "--setenv=VERSION=$VERSION" "--setenv=ARTIFACTS=$ARTIFACTS" ${lifecycle}`;

/** @param {string} step @returns {ReadonlyArray<Mirrored>} a step of the build job that the path runs unchanged */
const built = (step) => [{ job: "build", step }];

/** @type {ReadonlyArray<CanaryStep>} */
export const canaryPath = Object.freeze([
  {
    environment: ["MAIA_SOURCE_REVISION"],
    mirrors: [
      { job: "linux-host", script: compile, step: "Compile the helper" },
    ],
    name: "process host built",
    // The workflow hands the helper to the build job as an artifact; this step copies the helper there.
    script: `${compile}\nmkdir -p "$PROCESS_HOST"\ncp -p ${processHost} ${processHost}.build.json "$PROCESS_HOST/"`,
  },
  {
    environment: [
      "MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST",
      "MAIA_RELEASE_BUILD",
      "MAIA_RELEASE_VERSION",
      "MAIA_SOURCE_REVISION",
    ],
    mirrors: built("Build the public packages"),
    name: "public packages built",
    script:
      "pnpm --filter @maiaos/node... --filter @maiaos/client-core... --filter @maiaos/cli... build",
  },
  {
    // `prepare` refuses to run outside CI, so this step alone gets the two variables that say CI.
    environment: ["CI", "GITHUB_ACTIONS"],
    mirrors: built("Set the release version in every manifest"),
    name: "version set in the manifests",
    script:
      'node scripts/release/npm-packages.mjs prepare --version "$VERSION"',
  },
  {
    mirrors: built("Pack and verify the tarballs"),
    name: "tarballs packed and verified",
    script: `mkdir -p "$ARTIFACTS"
for DIRECTORY in packages/protocol packages/sdk packages/agent services/node packages/client-core apps/cli
do
  pnpm --dir "$DIRECTORY" pack --pack-destination "$ARTIFACTS"
done
node scripts/release/npm-packages.mjs verify --directory "$ARTIFACTS" --version "$VERSION"`,
  },
  {
    mirrors: built("Check that no test switch reaches the tarballs"),
    name: "test switches scanned",
    script:
      'node scripts/release/test-switch-scan.mjs --directory "$ARTIFACTS"',
  },
  {
    // The build job runs the lifecycle, then the test job runs it again on a clean runner; one host runs it once.
    mirrors: [
      { job: "build", script: workflowLifecycle, step: lifecycleStep },
      {
        job: "test-linux",
        script: `uname -r\n${workflowLifecycle}`,
        step: lifecycleStep,
      },
    ],
    name: "tarballs installed and lifecycle run",
    // The workflow's delegated unit is a system unit of the runner's user; this one is a user unit that carries the run's name.
    script: `systemd-run --user --quiet --wait --collect --pipe "--unit=$UNIT" ${delegated} ${unitPlace} ${lifecycle}`,
  },
  {
    mirrors: built(
      "Record the digests of the tarballs and the install lockfile",
    ),
    name: "digests recorded",
    script:
      '(cd "$ARTIFACTS" && sha256sum -- *.tgz maia-install.json > SHA256SUMS)',
  },
]);

/** The step after the workflow's: the packed canary staged for the updater's install, as the updater stages a release it fetched. */
export const stagedStep = "canary staged for the update";

/** The names of the timed steps, in order: what a timing file must hold. */
export const canaryStepNames = Object.freeze([
  ...canaryPath.map(({ name }) => name),
  stagedStep,
]);

const web =
  "the web app is a release file of its own that no test Node installs, and its build is not a small cost";
const references =
  "the references are documentation assets of a release; no package holds them";
const runtime =
  "a runner's Node.js runtime is group-writable; a local one is private already, and the install refuses it otherwise";
const noMac = "no macOS process host is built on a Linux host";

/**
 * The `run` steps of the mirrored jobs that the path leaves out, each named
 * `<job>: <step>` with its reason. A report's window names them.
 * @type {Readonly<Record<string, string>>}
 */
export const leftOut = Object.freeze({
  ["build: Build the web app"]: web,
  ["build: Check that the Node package carries the web archive's digest"]: web,
  ["build: Check that the references are reproducible"]: references,
  ["build: Give the Node.js runtime private permissions"]: runtime,
  ["build: Install dependencies"]:
    "the command runs in a checkout whose dependencies are installed",
  ["build: Pack the web app into a release file"]: web,
  ["build: Put the web archive's digest in the Node package"]: web,
  ["build: Record the digests of the web archive"]: web,
  ["build: Say that the Node package carries the Linux process host only"]:
    "a notice for the workflow's summary",
  ["build: Write the machine-readable references"]: references,
  ["darwin-host: Compile the helper"]: noMac,
  ["test-linux: Check the tarballs against the build's digests"]:
    "one host packs and installs the same files, so no download needs a check",
  ["test-linux: Give the Node.js runtime private permissions"]: runtime,
});

const unpublished = "nothing is published, so no registry holds the canary";

/** The jobs of the release workflow the path mirrors no step of, each with its reason. */
export const leftOutJobs = Object.freeze({
  latest: unpublished,
  plan: "it plans a release's version and channel; a local canary's two versions are fixed",
  publish: unpublished,
  release: "a local canary gets no tag, changelog entry or pre-release",
  verify: unpublished,
});

/** The variables of a mirrored workflow step that the path does not set, each with its reason. */
export const leftOutEnvironment = Object.freeze({
  ["MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST"]: noMac,
});
