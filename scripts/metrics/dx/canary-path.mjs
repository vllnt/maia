/**
 * The local-canary path: the build, pack and verify steps of the release
 * workflow (`.github/workflows/publish.yml`) that the recorded-canary command
 * (`canary.mjs`) times on one host. Each step runs its `script` under
 * `bash -e` with `VERSION`, `ARTIFACTS` and `PROCESS_HOST` set, as the
 * workflow does, and `UNIT`, the name of the run's unit for the lifecycle
 * check. `canary-path.test.mjs` compares this list with the workflow:
 * a step marked `same` runs the workflow step's script unchanged, any other
 * runs the commands in `shares`, and every other `run` step of the two jobs
 * is in `leftOut` with its reason.
 *
 * @typedef {Readonly<{ environment?: ReadonlyArray<string>; job: "build" | "linux-host"; name: string; same?: true; script: string; shares?: ReadonlyArray<string>; step: string }>} CanaryStep
 */

const processHost = "services/node/dist/bin/maia-process-host-linux-x64";
const lifecycle =
  'scripts/release/installed-lifecycle.mjs --version "$VERSION" --directory "$ARTIFACTS" --lifecycle';

/** @type {ReadonlyArray<CanaryStep>} */
export const canaryPath = Object.freeze([
  {
    environment: ["MAIA_SOURCE_REVISION"],
    job: "linux-host",
    name: "process host built",
    // The workflow hands the helper to the build job as an artifact; this step copies the helper there.
    script: `node services/node/scripts/build-linux-process-host.mjs --output ${processHost}\nmkdir -p "$PROCESS_HOST"\ncp -p ${processHost} ${processHost}.build.json "$PROCESS_HOST/"`,
    shares: [
      `node services/node/scripts/build-linux-process-host.mjs --output ${processHost}`,
    ],
    step: "Compile the helper",
  },
  {
    environment: [
      "MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST",
      "MAIA_RELEASE_BUILD",
      "MAIA_RELEASE_VERSION",
      "MAIA_SOURCE_REVISION",
    ],
    job: "build",
    name: "public packages built",
    same: true,
    script:
      "pnpm --filter @maiaos/node... --filter @maiaos/client-core... --filter @maiaos/cli... build",
    step: "Build the public packages",
  },
  {
    // `prepare` refuses to run outside CI, so this step alone gets the two variables that say CI.
    environment: ["CI", "GITHUB_ACTIONS"],
    job: "build",
    name: "version set in the manifests",
    same: true,
    script:
      'node scripts/release/npm-packages.mjs prepare --version "$VERSION"',
    step: "Set the release version in every manifest",
  },
  {
    job: "build",
    name: "tarballs packed and verified",
    same: true,
    script: `mkdir -p "$ARTIFACTS"
for DIRECTORY in packages/protocol packages/sdk packages/agent services/node packages/client-core apps/cli
do
  pnpm --dir "$DIRECTORY" pack --pack-destination "$ARTIFACTS"
done
node scripts/release/npm-packages.mjs verify --directory "$ARTIFACTS" --version "$VERSION"`,
    step: "Pack and verify the tarballs",
  },
  {
    job: "build",
    name: "test switches scanned",
    same: true,
    script:
      'node scripts/release/test-switch-scan.mjs --directory "$ARTIFACTS"',
    step: "Check that no test switch reaches the tarballs",
  },
  {
    job: "build",
    name: "tarballs installed and lifecycle run",
    // The workflow's delegated unit is a system unit of the runner's user; this one is a user unit that carries the run's name.
    script: `systemd-run --user --quiet --wait --collect --pipe "--unit=$UNIT" -p Delegate=yes -p DelegateSubgroup=node -p RuntimeMaxSec=600 "--working-directory=$PWD" "--setenv=PATH=$PATH" "--setenv=HOME=$HOME" "$(command -v node)" ${lifecycle}`,
    shares: [
      "-p Delegate=yes -p DelegateSubgroup=node -p RuntimeMaxSec=600",
      lifecycle,
    ],
    step: "Install the tarballs and run the Node lifecycle",
  },
  {
    job: "build",
    name: "digests recorded",
    same: true,
    script:
      '(cd "$ARTIFACTS" && sha256sum -- *.tgz maia-install.json > SHA256SUMS)',
    step: "Record the digests of the tarballs and the install lockfile",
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

/**
 * The `run` steps of the two workflow jobs that the path leaves out, each with
 * its reason. A report's window names them.
 * @type {Readonly<Record<string, string>>}
 */
export const leftOut = Object.freeze({
  ["Build the web app"]: web,
  ["Check that the Node package carries the web archive's digest"]: web,
  ["Check that the references are reproducible"]: references,
  ["Give the Node.js runtime private permissions"]:
    "a runner's Node.js runtime is group-writable; a local one is private already, and the install refuses it otherwise",
  ["Install dependencies"]:
    "the command runs in a checkout whose dependencies are installed",
  ["Pack the web app into a release file"]: web,
  ["Put the web archive's digest in the Node package"]: web,
  ["Record the digests of the web archive"]: web,
  ["Say that the Node package carries the Linux process host only"]:
    "a notice for the workflow's summary",
  ["Write the machine-readable references"]: references,
});

/** The variables of a mirrored workflow step that the path does not set, each with its reason. */
export const leftOutEnvironment = Object.freeze({
  ["MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST"]:
    "no macOS process host is built on a Linux host",
});
