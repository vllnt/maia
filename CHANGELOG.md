# Changelog

All notable changes to Maia are listed here in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form, and Maia ships canary releases only. The canary release workflow writes each release heading at its canary tag, so this copy on main holds none: read the headings in the copy at a tag.

## [Unreleased]

## [0.1.0-canary.704] - 2026-12-26

### Changed

- split the turn interrupt file over 400 lines (#1070)

## [0.1.0-canary.703] - 2026-12-26

### Changed

- split four CLI and client-core files over 400 lines (#1068)

## [0.1.0-canary.702] - 2026-12-26

### Changed

- group the database and seed test helpers (#1066)

## [0.1.0-canary.701] - 2026-12-26

### Changed

- split three test files over 400 lines (#1069)

## [0.1.0-canary.700] - 2026-12-26

### Changed

- split two Session lifecycle files over 400 lines (#1065)

## [0.1.0-canary.699] - 2026-12-26

### Changed

- split four files over 400 lines at one seam each (#1064)

## [0.1.0-canary.698] - 2026-12-26

### Changed

- move three script groups out of the root (18 to 10) (#1063)

## [0.1.0-canary.697] - 2026-12-26

### Changed

- group turn request steer and runtime into two scopes (#1062)

## [0.1.0-canary.696] - 2026-12-26

### Changed

- move the documentation policy into documentation/ (#1059)
- split five CLI files over 400 lines (#1061)

### Fixed

- a retried session create returns the first turn (#1060)

## [0.1.0-canary.695] - 2026-12-26

### Changed

- pin the session create label refusals and session stop (#1056)

### Fixed

- a task's drawer answers Nothing here while the Board is off (#1058)

## [0.1.0-canary.694] - 2026-12-26

### Changed

- split two Session test files over 400 lines (#1055)
- group the built-binary and restart test helpers (#1054)
- move four more checks into gate/ and arch/ (#1057)

## [0.1.0-canary.693] - 2026-12-26

### Changed

- group the session commands into scopes (#1053)

### Fixed

- give an in-place switch its own fence (#1047)

## [0.1.0-canary.692] - 2026-12-26

### Changed

- group the gate and architecture checks into folders (#1052)

## [0.1.0-canary.691] - 2026-12-26

### Changed

- group the storage and command test helpers (#1051)

## [0.1.0-canary.690] - 2026-12-26

### Changed

- group the update, access, network and process test helpers (#1041)
- group five sets of guard checks into folders (#1049)
- group the session turn commands into three scopes (#1050)

## [0.1.0-canary.689] - 2026-12-26

### Changed

- split the turn queue send, queue and test files (#1048)

## [0.1.0-canary.688] - 2026-12-26

### Changed

- split the session move test into three files (#1046)

## [0.1.0-canary.687] - 2026-12-26

### Changed

- group the Session application into four scopes (#1042)

## [0.1.0-canary.686] - 2026-12-26

### Changed

- group the command tree core into a tree scope (#1045)

## [0.1.0-canary.685] - 2026-12-26

### Changed

- move four groups of guard checks into folders (#1043)

## [0.1.0-canary.684] - 2026-12-26

### Changed

- group the Session storage into three scopes (#1040)
- group the executor test helpers and split their tests (#1044)

## [0.1.0-canary.683] - 2026-12-26

### Fixed

- move Maia to the Node 24.24.0 security release (#1013)

## [0.1.0-canary.682] - 2026-12-26

### Changed

- group the fake runtime and executor node test helpers (#1038)
- group scripts/lib into scoped folders (#1034)
- group scripts/benchmarks into scoped folders (#1039)

## [0.1.0-canary.681] - 2026-12-26

### Changed

- move the turbo, genericity and cli checks into folders (#1037)

## [0.1.0-canary.680] - 2026-12-26

### Changed

- group the remaining node scripts into folders (#1031)

## [0.1.0-canary.679] - 2026-12-26

### Changed

- group the turn storage into three scopes (#1036)

## [0.1.0-canary.678] - 2026-12-26

### Changed

- group the native host test helpers into a folder (#1035)

## [0.1.0-canary.677] - 2026-12-26

### Changed

- write the catalog lock into shard folders (#1033)

## [0.1.0-canary.676] - 2026-12-26

### Changed

- move the Tailwind and Playwright configs into config/ (#1032)

### Fixed

- find main's baseline in merge-queue runs (#1030)

## [0.1.0-canary.675] - 2026-12-26

### Changed

- move the Playwright configs run by flag into config/ (#1027)
- group the bench story fixtures into scoped folders (#1028)
- group the v150-v159 migrations into three folders (#1029)

## [0.1.0-canary.674] - 2026-12-26

### Changed

- group the v120-v129 migrations into three folders (#1025)
- group the evidence and latency scripts into folders (#1026)

## [0.1.0-canary.673] - 2026-12-26

### Changed

- move the replay harness helpers into scoped folders (#1023)
- fold the web app's ignore rule into the root file (#1022)
- move the leaf-run tests into the cli scope (#1024)

## [0.1.0-canary.672] - 2026-12-26

### Changed

- stop tracking the generated command permissions (#1021)

## [0.1.0-canary.671] - 2026-12-26

### Changed

- prove a Session write waits for the write permit (#1019)
- move the Windows Store icons into a subfolder (#1020)

## [0.1.0-canary.670] - 2026-12-26

### Changed

- split the Session tab e2e spec into three specs (#1017)
- split the migrate commands test into five files (#1018)

## [0.1.0-canary.669] - 2026-12-25

### Changed

- split the routine contract test into five files (#1014)
- move the Session operations into a session scope (#1015)
- split the Node API server into route and listener scopes (#1016)

## [0.1.0-canary.668] - 2026-12-25

### Changed

- split the permit store into a lifecycle scope (#1012)

## [0.1.0-canary.667] - 2026-12-25

### Changed

- move the migration registry into range files (#1008)
- split the orchestration commands test into six files (#1011)

## [0.1.0-canary.666] - 2026-12-25

### Changed

- exempt testing folders from the growth budget (#1010)

## [0.1.0-canary.665] - 2026-12-25

### Changed

- split the project home page test by what it covers (#1006)
- move the machine lease test fixtures into testing (#1007)
- split the integration authorization store into three files (#1009)

## [0.1.0-canary.664] - 2026-12-25

### Changed

- split the in-place switch integration test (#1005)

## [0.1.0-canary.663] - 2026-12-25

### Changed

- split the Codex transport into five files (#1004)

## [0.1.0-canary.662] - 2026-12-25

### Changed

- move the help page budgets out of the help test (#1003)

## [0.1.0-canary.661] - 2026-12-25

### Changed

- split the Codex session into seven files (#999)
- split the task-board e2e spec into two specs (#1002)
- move the database open path into an open scope (#1000)

## [0.1.0-canary.660] - 2026-12-25

### Changed

- move the dictation live fixture into native/testing (#1001)

## [0.1.0-canary.659] - 2026-12-25

### Fixed

- write each relay split line as its request ends (#998)

## [0.1.0-canary.658] - 2026-12-25

### Changed

- split the Skills package inspection into three files (#997)

## [0.1.0-canary.657] - 2026-12-25

### Changed

- split the Session create into five files (#994)
- split the foundation test into three scoped files (#996)

## [0.1.0-canary.656] - 2026-12-25

### Changed

- split the routine create screen and its tests (#993)
- split the worker folder resolver into three files (#992)
- split the e2e flow registry by section (#995)

## [0.1.0-canary.655] - 2026-12-25

### Fixed

- share one CLI probe among overlapping detects (#990)

## [0.1.0-canary.654] - 2026-12-25

### Fixed

- report unreadable code files and count a bare CR line end (#991)

## [0.1.0-canary.653] - 2026-12-25

### Added

- fail a code file that grows past 400 lines (#987)

### Changed

- move the Session create into a scoped folder (#989)

### Fixed

- end the relay's request to the Node when the shell leaves (#985)

## [0.1.0-canary.652] - 2026-12-25

### Changed

- split the Codex launch qualification test into two files (#988)

## [0.1.0-canary.651] - 2026-12-25

### Changed

- move the Session fork into a scoped folder (#984)
- split the state and head out of the Inbox view (#986)

## [0.1.0-canary.650] - 2026-12-25

### Changed

- split the controls out of the Workspace Agents table (#983)

### Fixed

- carry the Effect adapter allow-list across a split (#976)

## [0.1.0-canary.649] - 2026-12-25

### Changed

- name the operation on each relay split line (#980)

## [0.1.0-canary.648] - 2026-12-25

### Added

- hold folders to 10 files and new code files to 400 lines (#982)

## [0.1.0-canary.647] - 2026-12-25

### Changed

- split the Project tree out of the rail's Projects list (#979)
- split the executor Session binding test by responsibility (#981)

## [0.1.0-canary.646] - 2026-12-25

### Changed

- move the stream hub test helpers into a fixture (#977)
- move the relay split into its own folder (#978)

## [0.1.0-canary.645] - 2026-12-25

### Changed

- split the send-resume test into two files and a fixture (#973)
- split the pull request pane into header and tabs (#974)
- split the Claude Session fixture into two files (#975)

## [0.1.0-canary.644] - 2026-12-25

### Changed

- move the routine-request test helpers into a fixture (#972)
- time the legs of a slow iOS operation request (#967)

## [0.1.0-canary.643] - 2026-12-25

### Changed

- move the github-watch test helpers into a fixture (#968)
- move the Codex stand-in's model list to its own file (#969)
- split the GitHub client into two files (#970)
- split the faked Node answers into four families (#971)

## [0.1.0-canary.642] - 2026-12-25

### Changed

- split the browser previews into two files (#966)

## [0.1.0-canary.641] - 2026-12-25

### Changed

- split the release install into two files (#964)
- split the fork e2e spec and its page helpers (#963)
- move the node-api test helpers into a fixture (#965)

## [0.1.0-canary.640] - 2026-12-25

### Fixed

- send the iOS pairing code once, then fail fast (#955)

## [0.1.0-canary.639] - 2026-12-25

### Changed

- split the usage service contract from its implementation (#960)
- split the github tab e2e spec and its helpers (#961)

### Fixed

- let a CLI call end when the CLI closes its input unread (#962)

## [0.1.0-canary.638] - 2026-12-25

### Changed

- split the project e2e spec into two specs (#957)
- split the browser automation into two files (#958)
- split the code host listing into two files (#959)

## [0.1.0-canary.637] - 2026-12-25

### Changed

- split the upkeep test into two files (#956)

## [0.1.0-canary.636] - 2026-12-25

### Changed

- split the html-preview e2e spec into three specs (#949)
- split the release update into two files (#953)
- split the session-commands e2e spec into three specs (#954)

### Fixed

- print the iOS relay report before the step times out (#944)

## [0.1.0-canary.635] - 2026-12-25

### Changed

- split the PR watcher into two files (#951)
- split the install change test into two files (#952)

## [0.1.0-canary.634] - 2026-12-25

### Changed

- split the vendor CLI service and its test (#947)
- split the access store test into three files (#950)

## [0.1.0-canary.633] - 2026-12-24

### Changed

- split the test runtime layer into two files (#948)

## [0.1.0-canary.632] - 2026-12-24

### Changed

- split the project-page e2e spec into three specs (#946)

## [0.1.0-canary.631] - 2026-12-24

### Changed

- split the native host connection state into three files (#940)
- split the approval e2e spec into two specs and a helper (#942)
- split connection store mutations into two files (#943)
- split the native host protocol sequence into two files (#945)

## [0.1.0-canary.630] - 2026-12-24

### Changed

- fail a test process that leaves an entry in TMPDIR (#941)
- split connection application by family (#939)

## [0.1.0-canary.629] - 2026-12-24

### Changed

- split the routine store confirmation into two files (#938)
- move the dock sync step out of the frame layout module (#935)

## [0.1.0-canary.628] - 2026-12-24

### Changed

- split the connection folder into four scopes (#937)

### Fixed

- give each shell bridge request its operation's deadline (#926)

## [0.1.0-canary.627] - 2026-12-24

### Changed

- split the live terminal output into three files (#936)

## [0.1.0-canary.626] - 2026-12-24

### Changed

- move the worktree preview fixture into testing (#932)
- group the story KPI modules into four folders (#933)
- split native Terminal control into two files (#934)

## [0.1.0-canary.625] - 2026-12-24

### Changed

- split the live terminal launch into three files (#931)

## [0.1.0-canary.624] - 2026-12-24

### Changed

- split worktree create and diff into scopes (#930)

### Fixed

- drop a sent message's "No answer" bubble once the transcript holds it (#923)

## [0.1.0-canary.623] - 2026-12-24

### Changed

- wait for the database lock in the restart-test readers (#929)

## [0.1.0-canary.622] - 2026-12-24

### Changed

- wait for the database lock in the always-on host test (#928)

## [0.1.0-canary.621] - 2026-12-24

### Changed

- split the worktree integration test by scope (#927)

## [0.1.0-canary.620] - 2026-12-24

### Changed

- split the ACP conversation into four files (#924)

## [0.1.0-canary.619] - 2026-12-24

### Changed

- split worktree lifecycle and prune into scopes (#922)

### Fixed

- read a renamed file's package at the base in splits (#925)

## [0.1.0-canary.618] - 2026-12-24

### Changed

- split migrate report formatting from its commands (#921)

## [0.1.0-canary.617] - 2026-12-24

### Changed

- split the baseline split test into three files (#919)
- split the update run into install, soak and walk files (#920)

## [0.1.0-canary.616] - 2026-12-24

### Changed

- split the 498-line argument parser into two files (#917)
- split the cgroup delegation test into two files (#918)
- move the dock tab strip out of the tabs file (#914)

## [0.1.0-canary.615] - 2026-12-24

### Changed

- split worktree setup, config and context into scopes (#915)
- split five long Node tests into unit and integration files (#916)

## [0.1.0-canary.614] - 2026-12-24

### Changed

- skip the Maestro journeys for web e2e-only changes (#909)
- step back from the panel drawer before checking the page (#912)
- split the system setup into layers and scopes (#913)

### Fixed

- carry baseline entries across a split (#905)

## [0.1.0-canary.612] - 2026-12-24

### Changed

- split the orchestration storage file into scopes (#910)
- move the run ledger store into its own scope (#911)
- wait for the sidebar to fill before pressing a disabled row (#908)

## [0.1.0-canary.611] - 2026-12-24

### Changed

- split the agent permission storage test below the line limit (#907)

## [0.1.0-canary.610] - 2026-12-24

### Changed

- ignore a route still in flight when an approval test ends (#903)

## [0.1.0-canary.609] - 2026-12-24

### Changed

- split the 442-line fake ssh into two files (#902)
- move two run ledger modules into scopes and split the attention test (#904)
- move the orchestration storage into its own scope (#906)

## [0.1.0-canary.608] - 2026-12-24

### Changed

- split the voice relay storage file into seven files (#900)
- move two agent definition modules into scope folders (#901)

### Fixed

- stop two flakes in the typed composer e2e test (#875)

## [0.1.0-canary.607] - 2026-12-24

### Changed

- split the 930-line testing test into four files (#899)

## [0.1.0-canary.606] - 2026-12-24

### Changed

- split the worktree git adapter into scope files (#897)
- move four test fixtures into the scopes that use them (#898)

## [0.1.0-canary.605] - 2026-12-24

### Changed

- move the voice relay storage into its own scope (#896)

## [0.1.0-canary.604] - 2026-12-24

### Changed

- split the turn commands into four files (#895)
- move four execution modules into scope folders (#894)

## [0.1.0-canary.603] - 2026-12-24

### Changed

- cut the Node database resource into a leaf operations type (#893)

## [0.1.0-canary.602] - 2026-12-24

### Changed

- split the remote update live module (#891)
- take 32 files out of the 102-file type cycle (#892)

## [0.1.0-canary.601] - 2026-12-24

### Changed

- give the command tree rows their own scope (#890)

## [0.1.0-canary.600] - 2026-12-24

### Changed

- split six story case modules into folders (#889)

## [0.1.0-canary.599] - 2026-12-24

### Changed

- match the draft test's ln shim by its first argument (#886)

### Fixed

- wait for the launched stub before the launch tests clean up (#888)

## [0.1.0-canary.598] - 2026-12-24

### Changed

- move the telemetry trace span into the layer scope (#885)
- read the path plan lists from one file (#884)
- cut 15 files out of the 59-file withTypes cycle (#887)

## [0.1.0-canary.597] - 2026-12-24

### Changed

- split the plan target out of plan-store (#883)

## [0.1.0-canary.596] - 2026-12-24

### Changed

- move the routine modules into two scopes (#878)
- split the native-host folder into scope folders (#880)
- move the database file and restore modules into scopes (#882)

## [0.1.0-canary.595] - 2026-12-24

### Changed

- split the node launch into two scoped folders (#881)

## [0.1.0-canary.594] - 2026-12-24

### Changed

- split the doctor command into two scoped folders (#879)

## [0.1.0-canary.593] - 2026-12-23

### Changed

- move the interaction modules into three scopes (#876)
- split the codex folder into scope folders (#871)

## [0.1.0-canary.592] - 2026-12-23

### Changed

- split the local-node client into three scoped folders (#877)

## [0.1.0-canary.591] - 2026-12-23

### Changed

- move the release modules into three scopes (#873)
- split the local-node folder into two scopes (#874)

## [0.1.0-canary.590] - 2026-12-23

### Changed

- split the conversation connect file into scopes (#872)
- split the board input readers into parts (#870)

## [0.1.0-canary.589] - 2026-12-23

### Changed

- split the paired Node store into a part (#867)
- move the project workspace stores into scopes (#866)
- move the process resource manager and layers into scopes (#869)
- split the session row into a scope folder (#868)

## [0.1.0-canary.588] - 2026-12-23

### Changed

- move two remote-node pairs into subfolders (#864)
- split the frame routes into scopes (#865)
- move the pi-managed service types to conversation (#860)

## [0.1.0-canary.587] - 2026-12-23

### Changed

- split the assemble reads and settings into scopes (#857)
- type the observation database by the members it reads (#858)
- move the browser host and previews into their own scope (#863)
- split the github ship file into a part (#861)

## [0.1.0-canary.586] - 2026-12-23

### Changed

- move the webhook store into its own scope (#859)
- split the conversation view into scopes (#862)

## [0.1.0-canary.585] - 2026-12-23

### Changed

- split the admin monitor folder into scopes (#854)
- split the session approval commands into parts (#856)

## [0.1.0-canary.584] - 2026-12-23

### Changed

- split the launch folder into attachment and authority scopes (#851)
- split the session move command into four files (#852)
- split the shell-data assemble source and its tests (#853)
- match withTypes cycle edges by member and target (#855)

## [0.1.0-canary.583] - 2026-12-23

### Changed

- move the session spawn report into its own folder (#847)
- reuse the host's watch counter in the review provider (#850)
- split the live Terminal folder into scopes (#849)

## [0.1.0-canary.582] - 2026-12-23

### Changed

- remove the unused process tree sampler (#844)
- split the live Terminal storage folder into scopes (#846)
- move the chat fork flow out of the chat provider (#848)

## [0.1.0-canary.581] - 2026-12-23

### Changed

- move the shell-data load test helpers into a fixture (#843)
- move the outbox test's Node stand-in into a fixture (#845)

## [0.1.0-canary.580] - 2026-12-23

### Changed

- split the goal folder into scopes (#841)
- break the contract and launch type cycle (#836)

## [0.1.0-canary.579] - 2026-12-23

### Changed

- split the session command tree into slice files (#842)

## [0.1.0-canary.578] - 2026-12-23

### Changed

- read command tree rows from slice files (#839)
- move shell-data test helpers into testing fixtures (#840)

## [0.1.0-canary.577] - 2026-12-23

### Changed

- split the cockpit folder into scoped subfolders (#832)
- move two connection test helpers into testing folders (#837)

### Fixed

- count the latency spec's reads on a settled page (#838)

## [0.1.0-canary.576] - 2026-12-23

### Changed

- group the Rust modules into six folders (#831)
- split the session folder into scoped subfolders (#835)
- split the board folder into scopes (#834)
- lift the process-host wire files and the Pi JSONL decoder into scopes (#833)

## [0.1.0-canary.574] - 2026-12-23

### Changed

- move the integration authorization records into a scope (#830)

## [0.1.0-canary.573] - 2026-12-23

### Changed

- split the browser folder into two scoped subfolders (#829)

## [0.1.0-canary.572] - 2026-12-23

### Changed

- move the skills model into its own scope (#826)
- split the connection change feed and its tests (#827)
- split the application folder into scopes (#828)

## [0.1.0-canary.571] - 2026-12-23

### Changed

- split two pi-rpc folders into scoped folders (#824)
- split the Node API folder into scoped subfolders (#825)

## [0.1.0-canary.570] - 2026-12-23

### Changed

- move the updates files into two scopes (#823)

## [0.1.0-canary.569] - 2026-12-23

### Changed

- split the GitHub client and record modules into scopes (#821)
- split the remote update folder into scoped folders (#820)

### Fixed

- let the About spec settle a cancelled dialog animation (#822)

## [0.1.0-canary.568] - 2026-12-23

### Changed

- split the checks rerun out of the checks application (#819)
- split four project-page files over 400 lines (#816)
- move the connection files into three scopes (#818)

## [0.1.0-canary.567] - 2026-12-23

### Changed

- split the Node API observation stream into scoped parts (#814)
- split the sample Workspace data into two scopes (#815)
- split the Claude harness folder into scoped folders (#817)

## [0.1.0-canary.566] - 2026-12-23

### Changed

- split the picker rules into three scopes (#813)
- split two trigger files over 400 lines (#811)
- split the secret use module into scope and HTTP parts (#812)

## [0.1.0-canary.565] - 2026-12-23

### Changed

- split the launcher and persona form tests (#808)
- split three board files over 400 lines (#809)
- let a secret-answer read in flight end with its test (#810)

## [0.1.0-canary.564] - 2026-12-23

### Changed

- split the Session turn request handler into a scope (#807)

## [0.1.0-canary.563] - 2026-12-23

### Changed

- split nine files over 400 lines (#804)

## [0.1.0-canary.562] - 2026-12-23

### Changed

- split the remote host plan into scoped parts (#806)
- split the board folder into scoped subfolders (#805)

## [0.1.0-canary.561] - 2026-12-23

### Changed

- split four Node files over 400 lines (#801)

## [0.1.0-canary.560] - 2026-12-23

### Changed

- split three folders into scoped subfolders (#800)
- split the Session stream hub, Node API and migration 9 (#795)
- split eight preview-shell files over 400 lines (#803)
- split the Session switch file into a scoped folder (#802)

## [0.1.0-canary.559] - 2026-12-23

### Changed

- group the last shell specs and the panel e2e seeds (#798)

## [0.1.0-canary.558] - 2026-12-23

### Changed

- split six protocol folders into scoped subfolders (#788)
- split nine Node files over 400 lines (#796)

## [0.1.0-canary.557] - 2026-12-23

### Changed

- split the e2e root and the git hooks folder into scopes (#797)

## [0.1.0-canary.556] - 2026-12-23

### Changed

- split eleven baselined Node files over 400 lines (#793)
- split eight package folders into scoped subfolders (#794)

## [0.1.0-canary.555] - 2026-12-23

### Changed

- split seven tooling folders into scoped subfolders (#790)

## [0.1.0-canary.554] - 2026-12-23

### Changed

- split seven storage migration range folders (#792)

## [0.1.0-canary.553] - 2026-12-23

### Changed

- split two baselined Node modules (#789)
- raise the registry-parity scan bound to 12000 files (#791)

### Fixed

- keep the answer card's selection across the first transcript (#777)

## [0.1.0-canary.552] - 2026-12-22

### Changed

- split five more files over 400 lines (#782)

## [0.1.0-canary.551] - 2026-12-22

### Changed

- split two application request modules into scopes (#787)

## [0.1.0-canary.550] - 2026-12-22

### Changed

- split shell-data, html-preview and script folders (#781)
- split four Node modules that passed 400 lines (#784)
- share one setup across the session command unit suites (#786)

## [0.1.0-canary.549] - 2026-12-22

### Changed

- split the preview-shell testing fixtures into two folders (#783)

## [0.1.0-canary.548] - 2026-12-22

### Changed

- split 23 long files over 400 lines (#779)
- split six Node modules that passed 400 lines (#780)

## [0.1.0-canary.547] - 2026-12-22

### Changed

- split seven preview-shell folders into scoped subfolders (#775)
- split six Node folders by responsibility (#768)

## [0.1.0-canary.546] - 2026-12-22

### Changed

- cache the Playwright browser and retry its install (#774)

## [0.1.0-canary.545] - 2026-12-22

### Changed

- split seven preview-shell folders into scoped subfolders (#770)

### Fixed

- let a pure split join its recorded cycle (#776)

## [0.1.0-canary.544] - 2026-12-22

### Changed

- split five preview-shell folders into scoped subfolders (#773)

## [0.1.0-canary.543] - 2026-12-22

### Changed

- split eight Node folders into scopes (#767)
- split ten Node folders into scopes (#772)
- split eight folders by responsibility (#757)

## [0.1.0-canary.542] - 2026-12-22

### Changed

- split six CLI folders by responsibility (#761)
- split the conversation and people folders into scoped subfolders (#769)

## [0.1.0-canary.541] - 2026-12-22

### Changed

- split migrations v009 to v069 into folders (#771)
- split the app and web UI folders by responsibility (#765)

## [0.1.0-canary.540] - 2026-12-22

### Changed

- wait for the Session row and the Automation drawer (#754)

## [0.1.0-canary.539] - 2026-12-22

### Changed

- split three SDK and client-core folders by responsibility (#763)

### Fixed

- carry shrink-only baseline entries across renames (#766)
- keep a denied transcript available for Retry (#756)

## [0.1.0-canary.538] - 2026-12-22

### Changed

- split the remote installer folder by responsibility (#760)

## [0.1.0-canary.537] - 2026-12-22

### Fixed

- hand the open launcher to a page's first connection (#758)

## [0.1.0-canary.536] - 2026-12-22

### Changed

- split the public-check folder by responsibility (#759)

## [0.1.0-canary.535] - 2026-12-20

### Changed

- split the live shell into tested modules (#748)

## [0.1.0-canary.534] - 2026-12-20

### Changed

- split the command-line folder by responsibility (#749)

## [0.1.0-canary.533] - 2026-12-20

### Changed

- split the connection folder by responsibility (#750)

## [0.1.0-canary.532] - 2026-12-20

### Changed

- split the terminal scope by responsibility (#745)

## [0.1.0-canary.531] - 2026-12-20

### Changed

- break the connection type cycle at its four edges (#746)

## [0.1.0-canary.530] - 2026-12-20

### Fixed

- stop the e2e run's Node and Next when a signal ends the run (#741)

## [0.1.0-canary.529] - 2026-12-20

### Changed

- run extension tests on node:test, as the guide does (#742)

## [0.1.0-canary.528] - 2026-12-20

### Changed

- lead with release status, platforms and prerequisites (#743)

## [0.1.0-canary.527] - 2026-12-20

### Changed

- run every spec of the web config in the web E2E job (#713)

## [0.1.0-canary.526] - 2026-12-20

### Changed

- name the clients that use it and show a working example (#738)

## [0.1.0-canary.525] - 2026-12-20

### Fixed

- launch managed Pi Sessions on a Linux release Node (#739)

## [0.1.0-canary.524] - 2026-12-20

### Fixed

- keep the store's error when SQLite already ended a receipt write (#740)

## [0.1.0-canary.523] - 2026-12-20

### Changed

- wait for the group member before killing its leader (#737)

### Fixed

- keep the failure SQLite already rolled back in journal writes (#736)

## [0.1.0-canary.522] - 2026-12-20

### Fixed

- keep the failure SQLite already rolled back in Session commands (#735)

## [0.1.0-canary.521] - 2026-12-20

### Changed

- show how to check, test and build a static extension (#731)

## [0.1.0-canary.520] - 2026-12-20

### Fixed

- name a Codex turn read before its native key is saved (#727)

## [0.1.0-canary.519] - 2026-12-20

### Changed

- keep skills out of the minor-and-patch group (#730)

### Fixed

- keep the new page's focus when a dialog closes (#728)

## [0.1.0-canary.518] - 2026-12-20

### Added

- opt in to event retention with node.event_retention (#700)

## [0.1.0-canary.517] - 2026-12-20

### Fixed

- run scriptc 0.6's launcher after the canary's install too (#729)

## [0.1.0-canary.516] - 2026-12-20

### Fixed

- decode stored rows with schemas instead of casting them (#725)

## [0.1.0-canary.515] - 2026-12-20

### Fixed

- read an extension folder with a trailing slash (#726)

## [0.1.0-canary.514] - 2026-12-20

### Added

- export the extension manifest schema and folder check (#723)

### Changed

- run scriptc 0.6's launcher once after install, and move to 0.6.0 (#724)

## [0.1.0-canary.513] - 2026-12-20

### Fixed

- name a copy import in every install line (#719)

## [0.1.0-canary.512] - 2026-12-20

### Changed

- keep package README links working outside the checkout (#715)

## [0.1.0-canary.511] - 2026-12-20

### Fixed

- keep prettier and react-native out of the minor-and-patch group (#718)

## [0.1.0-canary.510] - 2026-12-19

### Changed

- check every publisher's folder, not a hand list (#712)
- keep an exact CLAUDE.md copy beside each AGENTS.md (#705)
- hold type escapes shrink-only and burn packages/agent's down to 0 (#710)

### Fixed

- give a new remote named profile its own config.toml (#711)

## [0.1.0-canary.509] - 2026-12-19

### Changed

- give Pi and @vllnt/eslint-config their own Dependabot pull requests (#709)

## [0.1.0-canary.508] - 2026-12-19

### Fixed

- close the review gaps of the Board extension (#708)

## [0.1.0-canary.507] - 2026-12-19

### Fixed

- move semver to 6.3.2 and 7.8.6 for GHSA-rfgr-cjwv-66j6 (#706)

## [0.1.0-canary.506] - 2026-12-19

### Fixed

- replay a confirmed setup only after its stored result parses (#707)

## [0.1.0-canary.505] - 2026-12-19

### Added

- ship the Board read view as the first default extension (#704)

## [0.1.0-canary.504] - 2026-12-19

### Fixed

- make native:gate --all gate the native programs (#702)

## [0.1.0-canary.503] - 2026-12-19

### Changed

- wait for a timed-out execution command to settle before checking its replay (#703)

## [0.1.0-canary.502] - 2026-12-19

### Changed

- treat extensions/ as a workspace container in every check (#698)

## [0.1.0-canary.501] - 2026-12-19

### Changed

- move the native compiler's install root under scripts/quality (#699)

## [0.1.0-canary.500] - 2026-12-19

### Changed

- move the retained license notices under scripts/release (#695)

## [0.1.0-canary.499] - 2026-12-19

### Added

- detect pi and plan its approval in maia setup (#692)

### Changed

- print the built tests a remote host script change needs (#697)

## [0.1.0-canary.498] - 2026-12-19

### Fixed

- note running Sessions per webhook so a pruned start still ends one episode (#693)

## [0.1.0-canary.497] - 2026-12-19

### Changed

- fail a restore whose Session comes back failed (#694)

## [0.1.0-canary.496] - 2026-12-19

### Fixed

- give Nightly's and Dev's profile its own config.toml (#690)

## [0.1.0-canary.495] - 2026-12-19

### Changed

- wait the full 2 minutes for Sessions after Pair (#686)

### Fixed

- end a Codex turn Maia stopped with Maia's stop, not the exit (#691)

## [0.1.0-canary.494] - 2026-12-19

### Changed

- catch base64 and split copies in the secrets leak search (#688)

## [0.1.0-canary.493] - 2026-12-19

### Fixed

- print a fixed line when Maestro seeding fails (#679)

## [0.1.0-canary.492] - 2026-12-19

### Fixed

- wait out the native helper's cleanup deadline before aborting it (#676)

## [0.1.0-canary.491] - 2026-12-19

### Changed

- check the harness the first-run Session answered on (#687)

## [0.1.0-canary.490] - 2026-12-19

### Fixed

- give each dev and lab profile its own config.toml, safely (#685)

## [0.1.0-canary.489] - 2026-12-19

### Changed

- compare a Codex replay's deltas by text, not record count (#683)

## [0.1.0-canary.488] - 2026-12-19

### Changed

- bind each webhook-loopback test to its own confirmation (#682)
- log fixed send-state fields around the Maestro send (#681)

## [0.1.0-canary.487] - 2026-12-19

### Fixed

- say why a release file could not be fetched (#677)
- refuse at once a runtime root no Node can create (#680)

## [0.1.0-canary.486] - 2026-12-19

### Changed

- prove a home's clean-up refuses records it cannot trust (#678)

## [0.1.0-canary.485] - 2026-12-19

### Changed

- ratchet inline group and other write masks in the Node (#628)

### Fixed

- show that a relayed start reason was cut (#675)

## [0.1.0-canary.484] - 2026-12-19

### Changed

- run each story's verifier cases four at a time (#673)

## [0.1.0-canary.483] - 2026-12-19

### Fixed

- check the profile name before discovery reads config (#674)

## [0.1.0-canary.482] - 2026-12-19

### Changed

- scan every byte a secrets run shows for a value's copy (#663)

### Fixed

- keep a failed start's error within the protocol message limit (#672)

## [0.1.0-canary.481] - 2026-12-19

### Changed

- remove dead declarations and unused exports (#671)

## [0.1.0-canary.480] - 2026-12-19

### Added

- discover the Node a profile's runtime.root names (#670)

## [0.1.0-canary.479] - 2026-12-19

### Changed

- check a served trigger create's receipt and every setup receipt field (#667)

## [0.1.0-canary.478] - 2026-12-19

### Fixed

- let a new lint rule seed its first baseline counts (#668)

## [0.1.0-canary.477] - 2026-12-19

### Changed

- prove a webhook reaches the Node's loopback only when allowed (#657)

## [0.1.0-canary.476] - 2026-12-19

### Fixed

- pair the iOS shell again only when the code was never sent (#665)

## [0.1.0-canary.475] - 2026-12-19

### Added

- give each profile its own config.toml (#656)

### Changed

- remove SDK and client-core code nothing calls (#666)

## [0.1.0-canary.474] - 2026-12-19

### Changed

- move community files to .github and fold ARCHITECTURE.md (#664)

## [0.1.0-canary.473] - 2026-12-19

### Changed

- tie each reach and setup confirmation to its own receipt (#648)

## [0.1.0-canary.472] - 2026-12-19

### Changed

- let the process host's input frame any write itself (#627)

## [0.1.0-canary.471] - 2026-12-18

### Fixed

- keep trigger signing secrets in the owner-only file store (#649)

## [0.1.0-canary.470] - 2026-12-18

### Changed

- accept a served trigger create with its own receipt (#659)

## [0.1.0-canary.469] - 2026-12-18

### Changed

- move Grok and Antigravity into their own executor folders (#658)

### Fixed

- interrupt a turn at the Session's revision (#630)

## [0.1.0-canary.468] - 2026-12-18

### Fixed

- refuse hooks in a worktree whose node_modules links elsewhere (#660)

## [0.1.0-canary.467] - 2026-12-18

### Fixed

- make the vendor-limits scenario prove a limit changed (#655)

## [0.1.0-canary.466] - 2026-12-18

### Added

- check a pull request draft's text before the push (#653)

## [0.1.0-canary.465] - 2026-12-18

### Changed

- prove a Session's message queue, promote and resume (#650)

## [0.1.0-canary.464] - 2026-12-18

### Fixed

- measure a base that pins another exact Node under the candidate's (#651)
- end the macOS hangup and Pi probe quarantines and warn before a quarantine ends (#652)

## [0.1.0-canary.463] - 2026-12-18

### Changed

- prove secrets' refusals, no leak and masked use on loopback (#645)

### Fixed

- keep a paired client's webhooks off the Node's loopback (#646)

## [0.1.0-canary.462] - 2026-12-18

### Fixed

- keep the repository's overrides in the shipped install project (#644)

## [0.1.0-canary.461] - 2026-12-18

### Changed

- prove the reach listener refuses every loopback-only operation (plat.selfhost) (#641)

## [0.1.0-canary.460] - 2026-12-18

### Fixed

- read release records through one no-follow open file (#639)

## [0.1.0-canary.459] - 2026-12-18

### Changed

- run every check a failed scope job promises (#640)

## [0.1.0-canary.458] - 2026-12-18

### Changed

- restore the build cache and the Session browser in the Node test shards (#637)
- prove the CLI confirms a setup that names dev and teardown (#638)

## [0.1.0-canary.457] - 2026-12-18

### Added

- fail a change that grows a legacy baseline (#636)

### Changed

- prove a gateway account's create, replay, reads and state on a default Node (#631)

## [0.1.0-canary.456] - 2026-12-18

### Changed

- refresh the Node test shard weights (#634)

## [0.1.0-canary.455] - 2026-12-18

### Fixed

- close the restructure proof's edge cases (#632)

## [0.1.0-canary.454] - 2026-12-17

### Changed

- prove a blank board task text is refused and any task drafts a goal (PROOF-DUE-612) (#624)

## [0.1.0-canary.453] - 2026-12-17

### Added

- add a move codemod, a public surface proof and a path check (#622)

## [0.1.0-canary.452] - 2026-12-17

### Changed

- give the tooling and package test jobs 15 minutes (#629)

## [0.1.0-canary.451] - 2026-12-17

### Fixed

- refuse to pass a public draft checked without a term list (#625)

## [0.1.0-canary.450] - 2026-12-17

### Fixed

- confirm a preview that names dev, teardown or a proposal (#620)

## [0.1.0-canary.449] - 2026-12-17

### Changed

- run the tooling and package tests in two jobs (#623)

## [0.1.0-canary.448] - 2026-12-17

### Changed

- prove the rest of the version clean-up's keep rules (PROVE-573-REST) (#621)

## [0.1.0-canary.447] - 2026-12-17

### Changed

- prove a stopped Session leaves no dev server (PROOF-DUE-586) (#619)

## [0.1.0-canary.446] - 2026-12-17

### Changed

- prove integration plan refuses an old, silent or unbounded Codex (#600, #610) (#618)

## [0.1.0-canary.445] - 2026-12-17

### Fixed

- refuse whitespace-only task text and draft a goal from any task (#612)

## [0.1.0-canary.444] - 2026-12-17

### Changed

- read Session worktree outcomes through the public event read (sess.wsprep) (#614)
- prove maia-node's group help and a leading --json (PROOF-DUE-605) (#615)

## [0.1.0-canary.443] - 2026-12-17

### Changed

- prove the published Node refuses a corrupt updater state and retries a stale policy (#587) (#608)

## [0.1.0-canary.442] - 2026-12-17

### Changed

- prove each release switch's restore point, data and clean-up (upd.channels) (#611)

## [0.1.0-canary.441] - 2026-12-17

### Changed

- prove setup from a file end to end (setup.config) (#604)

### Fixed

- bound Codex versions and recheck the planned Codex file (#610)

## [0.1.0-canary.440] - 2026-12-17

### Fixed

- stop a dev server that has not listened when its preview stops (#586)

## [0.1.0-canary.439] - 2026-12-17

### Changed

- prove an update removes the versions a home no longer keeps (#609)

## [0.1.0-canary.438] - 2026-12-17

### Fixed

- answer maia-node <group> --help and a leading --json (#605)

## [0.1.0-canary.437] - 2026-12-17

### Changed

- prove the reach listener's credential rules (plat.selfhost) (#603)
- prove the published SDK reads each refusal and unreadable answer (#596) (#607)

## [0.1.0-canary.436] - 2026-12-17

### Added

- remove installed versions a Maia home no longer keeps (#573)

## [0.1.0-canary.435] - 2026-12-17

### Fixed

- refuse to plan an old or unresponsive Codex (#600)
- refuse out-of-range updater times; retry a stale policy (#587)

## [0.1.0-canary.434] - 2026-12-17

### Changed

- let a story own its verifier cases so a new story edits no shared test (#602)

## [0.1.0-canary.433] - 2026-12-17

### Fixed

- serve Session worktree outcomes through the public event read (#569)

## [0.1.0-canary.432] - 2026-12-17

### Fixed

- re-adopt a repository whose volume a reboot renumbered (#579)

## [0.1.0-canary.431] - 2026-12-17

### Changed

- try every documented setting, profile and cap promise (setup.config) (#601)

## [0.1.0-canary.430] - 2026-12-17

### Changed

- let a story own its KPI module so a new story edits no shared file (#599)

## [0.1.0-canary.429] - 2026-12-17

### Changed

- prove a turn finishes after its client leaves (auto.always) (#597)

## [0.1.0-canary.428] - 2026-12-17

### Fixed

- end the managed worker cleanly when its reader is gone (#598)

## [0.1.0-canary.427] - 2026-12-17

### Changed

- check the first run's harness and wait for it to go idle (setup.onboard) (#595)

### Fixed

- keep an unreadable read's answer invalid and the Node's 413 and 426 refusals (#596)

## [0.1.0-canary.426] - 2026-12-17

### Fixed

- keep a Session process running when a write meets EPIPE (#594)

## [0.1.0-canary.425] - 2026-12-17

### Fixed

- let green required CI on HEAD stand in for the full gate stamp (#592)

## [0.1.0-canary.424] - 2026-12-17

### Changed

- prove where the Node listens before and after reach (plat.selfhost) (#593)

## [0.1.0-canary.423] - 2026-12-17

### Changed

- check what setup made in the first-run verifier (setup.onboard) (#591)

### Fixed

- stop a broken test-child input pipe raising an uncaught EPIPE (#589)

## [0.1.0-canary.422] - 2026-12-17

### Fixed

- leave the Node suite to CI and run its related tests locally (#588)

## [0.1.0-canary.421] - 2026-12-17

### Changed

- prove a stopped Node resumes the cut turn as itself (auto.always) (#583)

## [0.1.0-canary.420] - 2026-12-17

### Fixed

- stop a Codex worker that ignores a person's interrupt (#584)

## [0.1.0-canary.419] - 2026-12-17

### Changed

- give provider-connect a verifier that checks the run (#581)

## [0.1.0-canary.418] - 2026-12-17

### Fixed

- let the onboarding drive answer a terminal that already ended (#585)

## [0.1.0-canary.417] - 2026-12-17

### Fixed

- fail a package stage that turbo left unfinished (#582)

## [0.1.0-canary.416] - 2026-12-17

### Changed

- prove Node settings and setup from a file on a default Node (setup.config) (#578)

## [0.1.0-canary.415] - 2026-12-16

### Fixed

- flag private hostnames in the private-data policy (#577)

## [0.1.0-canary.414] - 2026-12-16

### Changed

- cover every release-channels check and skip nightlies (#580)

## [0.1.0-canary.413] - 2026-12-16

### Changed

- run every canary story's own verifier (#572)
- prove release channels on the published canary (upd.channels) (#575)

## [0.1.0-canary.412] - 2026-12-16

### Fixed

- refuse credential-shaped values in a public draft (#574)

## [0.1.0-canary.411] - 2026-12-16

### Added

- preview a Session's confirmed dev server in its browser (#562)

## [0.1.0-canary.410] - 2026-12-16

### Added

- add a pre-critic check before a review (#571)

## [0.1.0-canary.409] - 2026-12-16

### Changed

- prove parallel Sessions on the published canary (sess.parallel) (#567)

## [0.1.0-canary.408] - 2026-12-16

### Changed

- prove a fork at a turn on the published canary (sess.fork) (#568)

## [0.1.0-canary.407] - 2026-12-16

### Changed

- run branch dispatches in their own concurrency group (#570)

## [0.1.0-canary.406] - 2026-12-16

### Changed

- prove one worktree per Session on the published canary (sess.worktree) (#564)

## [0.1.0-canary.405] - 2026-12-16

### Added

- show a Project's effective tool rules from the CLI (#557)

### Changed

- prove team members and roles on the published canary (id.team) (#560)

## [0.1.0-canary.404] - 2026-12-16

### Added

- decide agent tool requests by a Project's allow, ask and deny rules (#555)

## [0.1.0-canary.403] - 2026-12-16

### Changed

- prove sandboxed agent runs on the published canary (id.sandbox) (#563)

## [0.1.0-canary.402] - 2026-12-16

### Changed

- prove secrets for agents on the published canary (id.secrets) (#558)

## [0.1.0-canary.401] - 2026-12-16

### Changed

- run restore-source-stopped in the canary verification (plat.selfhost) (#559)

## [0.1.0-canary.400] - 2026-12-16

### Changed

- prove confirm-before-change on the published canary (id.confirm) (#552)

## [0.1.0-canary.399] - 2026-12-16

### Added

- run a Project's confirmed teardown before removing a worktree (#556)

### Fixed

- fence a restored approval when the source Node is stopped (#553)

## [0.1.0-canary.398] - 2026-12-16

### Added

- record a before and after screenshot pair (sess.visualverify) (#554)

## [0.1.0-canary.397] - 2026-12-16

### Added

- prove backup-and-restore and remote-node on the published canary (#551)

## [0.1.0-canary.396] - 2026-12-16

### Fixed

- name the shared folder when agents detect is refused (#549)

## [0.1.0-canary.395] - 2026-12-16

### Changed

- prove the audit trail on the published canary (id.audit) (#548)

## [0.1.0-canary.394] - 2026-12-16

### Fixed

- name the re-approval step when a restore fences an agent (#547)
- read the turn.steered event a steer-promote records (#550)

## [0.1.0-canary.392] - 2026-12-15

### Added

- prove provider-connect on the published canary (#545)

### Fixed

- read the stop a snapshot restore records (#544)
- let a new worktree reuse a removed worktree's inode (#546)

## [0.1.0-canary.391] - 2026-12-15

### Fixed

- run first-run on a default installed Node (#542)

## [0.1.0-canary.390] - 2026-12-15

### Added

- prove self-setup in the canary verification (#543)

### Fixed

- accept the Skills package in its own pnpm 11 store folder (#540)

## [0.1.0-canary.389] - 2026-12-15

### Fixed

- name every writable package folder in the umask 002 refusal (#535)

## [0.1.0-canary.388] - 2026-12-15

### Added

- measure how a new person connects each agent CLI (#532)

### Changed

- run the stories in a delegated cgroup (#541)

### Fixed

- match install guidance to the documented install line (#538)
- pass doctor with one ready harness, report the others not set up (#534)

## [0.1.0-canary.387] - 2026-12-15

### Added

- resume a turn whose agent process ended, under the D-265 cap (#539)

## [0.1.0-canary.386] - 2026-12-15

### Fixed

- start a new Node after the last one was killed (#537)

## [0.1.0-canary.385] - 2026-12-15

### Added

- verify each published canary against the user stories (#531)

## [0.1.0-canary.384] - 2026-12-15

### Fixed

- deny the install scripts in allowBuilds before the library install (#536)

## [0.1.0-canary.383] - 2026-12-15

### Changed

- run Project Page statements on the store connection (#529)

## [0.1.0-canary.382] - 2026-12-15

### Fixed

- move canary for every package only after the release (#533)

## [0.1.0-canary.381] - 2026-12-15

### Changed

- prove a service-run Node finishes turns with no client (#530)

### Fixed

- start Terminals on a host whose /proc hides other processes (#525)

## [0.1.0-canary.380] - 2026-12-15

### Added

- measure install to first answer with bench:measure first-run (#528)

### Changed

- run routine statements on the store connection (#524)

## [0.1.0-canary.378] - 2026-12-15

### Fixed

- name a changed agent package and its fix at start (#523)
- clean up after Ctrl-C in maia node start and keep home out of JSON (#527)

## [0.1.0-canary.377] - 2026-12-15

### Added

- measure story KPIs unattended with bench:measure (#510)

### Changed

- prove a Linux Node resumes its Sessions after SIGKILL (#522)

## [0.1.0-canary.376] - 2026-12-15

### Changed

- roll a crash-looping packed canary back under its service manager (#516)

### Fixed

- show why the Node did not start in maia node start (#521)

## [0.1.0-canary.375] - 2026-12-15

### Fixed

- deny the unneeded install scripts in the library install line (#520)

## [0.1.0-canary.374] - 2026-12-15

### Changed

- route routine trigger create confirmation through the kernel (#519)

## [0.1.0-canary.373] - 2026-12-15

### Changed

- exempt @maiaos from pnpm's release age in library installs (#518)
- speed up the Skills package check under host load (#514)

## [0.1.0-canary.372] - 2026-12-15

### Changed

- install the current canary on pnpm 11 and later (#517)

## [0.1.0-canary.371] - 2026-12-15

### Added

- bind Session placement, search and turn steer to typed SDK methods (#508)

### Fixed

- ask the idle-footprint story for eight Sessions (#515)

## [0.1.0-canary.370] - 2026-12-15

### Fixed

- reach a first Session without a second terminal or a failed Node start (#511)
- prove a cooperative Linux agent gone after a crash (#513)

## [0.1.0-canary.369] - 2026-12-15

### Fixed

- let the home-path rule pass the placeholder words me and you (#512)

## [0.1.0-canary.368] - 2026-12-15

### Changed

- describe features in comments without planning labels (#509)

## [0.1.0-canary.367] - 2026-12-15

### Changed

- share one private-data policy across scanners (#506)

### Fixed

- keep the vendor authorization's storage connection open (#507)

## [0.1.0-canary.366] - 2026-12-15

### Changed

- tighten names, tests and comments from recent reviews (#505)

## [0.1.0-canary.365] - 2026-12-15

### Changed

- verify and spend confirmation proofs inside the kernel transaction (#504)

## [0.1.0-canary.364] - 2026-12-15

### Changed

- route project page writes through the kernel call (#503)

## [0.1.0-canary.363] - 2026-12-15

### Added

- bind Session git and background to typed SDK methods (#499)

### Changed

- make the CLI transport and execution restart tests deterministic (#501)
- give project discovery and code-host reads typed methods (#498)

### Fixed

- JSON error envelope on runtime mismatch and accept --profile on local commands (#502)
- decode the whole board kernel request before the writer lock (#494)

## [0.1.0-canary.362] - 2026-12-14

### Added

- route the other goal changes through the Effect kernel call (#493)

### Changed

- route project link confirmation through the kernel call (#497)

### Fixed

- scan symlink targets and binary files for listed private terms (#500)

## [0.1.0-canary.361] - 2026-12-14

### Changed

- route routine pause, resume and trigger disable through the kernel (#496)

## [0.1.0-canary.360] - 2026-12-14

### Added

- bind Session fork and switch to typed SDK methods (#489)

## [0.1.0-canary.359] - 2026-12-14

### Added

- add six agent meta-tool contracts (#492)

## [0.1.0-canary.358] - 2026-12-14

### Added

- check what a push or pull request publishes before it leaves (#491)

## [0.1.0-canary.357] - 2026-12-14

### Added

- generate board task cancel and reopen usage from the catalog (#488)

## [0.1.0-canary.356] - 2026-12-14

### Added

- run CI's exact metrics in the local gate (#490)

## [0.1.0-canary.355] - 2026-12-14

### Added

- route goal.mark through the Effect kernel call (#487)

## [0.1.0-canary.354] - 2026-12-14

### Added

- route board.task.needs.replace through the kernel (#486)

## [0.1.0-canary.353] - 2026-12-13

### Added

- run gateway Sessions through a supervised model proxy (#485)

## [0.1.0-canary.352] - 2026-12-13

### Changed

- run the CLI command tree test in the quick checks (#484)

## [0.1.0-canary.351] - 2026-12-13

### Changed

- give every surface gap kind an owner and review day (#483)

## [0.1.0-canary.350] - 2026-12-13

### Added

- route board.task.update through the Effect kernel call (#482)

## [0.1.0-canary.349] - 2026-12-13

### Fixed

- relay model proxy bodies and release upstreams per request (#481)

## [0.1.0-canary.348] - 2026-12-12

### Added

- generate board task list and show usage from the catalog (#480)

## [0.1.0-canary.347] - 2026-12-12

### Added

- route board.task.create through the Effect kernel call (#479)

## [0.1.0-canary.346] - 2026-12-12

### Added

- bind pull request merge and session pause to typed methods (#475)
- render the UI spec catalog with json-render (#477)

## [0.1.0-canary.345] - 2026-12-12

### Changed

- read a gateway key file with bounded synchronous calls (#478)

## [0.1.0-canary.344] - 2026-12-12

### Added

- bind the seven Session marks to typed SDK methods (#473)

## [0.1.0-canary.343] - 2026-12-12

### Added

- route board.task.reopen through the Effect kernel call (#476)

## [0.1.0-canary.342] - 2026-12-12

### Added

- read a gateway Connection's profile key read-only in the model proxy (#474)

## [0.1.0-canary.341] - 2026-12-12

### Added

- route board.task.assign through the Effect kernel call (#472)

## [0.1.0-canary.340] - 2026-12-12

### Changed

- take 14 minor and patch upgrades from #431 (#464)

## [0.1.0-canary.339] - 2026-12-12

### Changed

- keep upstream model proxy connections alive (#470)

## [0.1.0-canary.338] - 2026-12-12

### Changed

- bump download-artifact pin to v8.0.2 (#469)

## [0.1.0-canary.337] - 2026-12-12

### Changed

- check the typed call table in the build, write it on pins:write (#468)

## [0.1.0-canary.336] - 2026-12-12

### Fixed

- keep the phone frame off the bottom edge and unscrolled (#466)

## [0.1.0-canary.335] - 2026-12-12

### Changed

- pin actions/cache restore and save to v6.1.0 (#467)

## [0.1.0-canary.334] - 2026-12-12

### Changed

- add the model proxy latency benchmark (#465)

## [0.1.0-canary.333] - 2026-12-12

### Added

- route board.task.cancel through an Effect kernel call (#463)

## [0.1.0-canary.332] - 2026-12-12

### Fixed

- check operation file registration and discover SDK clients (#462)

## [0.1.0-canary.331] - 2026-12-12

### Changed

- bump setup-node, upload-artifact and pnpm action-setup pins (#460)

## [0.1.0-canary.330] - 2026-12-12

### Changed

- hold the machine calm where the bell is compared with the Inbox (#461)

## [0.1.0-canary.329] - 2026-12-12

### Changed

- generate the typed call's operation table at build time (#459)

## [0.1.0-canary.328] - 2026-12-12

### Changed

- keep each board operation descriptor in its own file (#458)

## [0.1.0-canary.327] - 2026-12-12

### Changed

- report Node island reasons by dependency (#457)

## [0.1.0-canary.326] - 2026-12-12

### Changed

- run the CLI differential suite on macOS (#450)

## [0.1.0-canary.325] - 2026-12-12

### Added

- add the coordination store port on the Node's SQLite connection (#454)

## [0.1.0-canary.324] - 2026-12-12

### Changed

- replace operation pins with a catalog lock sharded by domain (#452)
- build the shell from the protocol slot list (#456)

## [0.1.0-canary.323] - 2026-12-12

### Changed

- bump the minor-and-patch group across 2 directories with 2 updates (#447)

## [0.1.0-canary.322] - 2026-12-11

### Changed

- gate the native programs on outcomes instead of the islands flag (#455)

## [0.1.0-canary.321] - 2026-12-11

### Added

- add the model proxy as an Effect library with a loopback bin (#451)

## [0.1.0-canary.320] - 2026-12-11

### Changed

- explain what Maia is building and what works today (#453)

## [0.1.0-canary.319] - 2026-12-11

### Changed

- run the native programs on Effect 4.0.0 in their own install roots (#446)

## [0.1.0-canary.318] - 2026-12-11

### Added

- let Desktop edit board tasks (#434)

### Changed

- audit that every operation refuses excess request properties (#445)
- ratchet direct node:sqlite imports in the Node (#443)

## [0.1.0-canary.317] - 2026-12-11

### Changed

- use the codex-cli harness id (#444)

## [0.1.0-canary.316] - 2026-12-11

### Added

- host and model-proxy prototypes on Effect, measured by the native gate (#438)

### Changed

- add the black-box differential suite (#435)

## [0.1.0-canary.315] - 2026-12-11

### Added

- add the UI spec schema, catalog v1 and slot list (P3a-1) (#439)

### Changed

- record the native node go/no-go: node stays on Node (#441)

## [0.1.0-canary.314] - 2026-12-11

### Changed

- add AGENTS.md line budgets and architecture page drift checks (#440)

### Fixed

- read no command list for a Session without an executor (#437)

## [0.1.0-canary.312] - 2026-12-11

### Changed

- fix the Tasks list and PR-sheet E2E on main (#436)

## [0.1.0-canary.311] - 2026-12-11

### Fixed

- phone-width inbox, decline prompt, PR sheet and picker (#433)

## [0.1.0-canary.310] - 2026-12-11

### Added

- delegate a task to a Session and follow its PR and goal (#422)

## [0.1.0-canary.309] - 2026-12-11

### Changed

- pin scriptc in tools/native and add the native gate (#429)

### Fixed

- answer a board revision conflict with 409 (#432)

## [0.1.0-canary.308] - 2026-12-11

### Changed

- bump Effect to 4.2.1 (#430)

## [0.1.0-canary.307] - 2026-12-11

### Added

- opinionated Tasks views, keys and v155 board fields (#423)

## [0.1.0-canary.306] - 2026-12-11

### Fixed

- drop the CLI from the Node's runtime dependencies and keep latest on the newest canary (#425)

## [0.1.0-canary.305] - 2026-12-11

### Fixed

- exempt one reviewed blob, scope the fixture allowlist (#426)

## [0.1.0-canary.304] - 2026-12-10

### Added

- HTTPS Nodes and per-Node pairings (#421)

## [0.1.0-canary.303] - 2026-12-10

### Changed

- publish the target architecture and add check:architecture (#424)

## [0.1.0-canary.302] - 2026-12-10

### Added

- run Antigravity reading Sessions under macOS Seatbelt (#419)

## [0.1.0-canary.301] - 2026-12-10

### Fixed

- give ACP and Pi Sessions Project instructions on turn 1 (#420)

## [0.1.0-canary.300] - 2026-12-10

### Added

- refine the task model with triage, review and priority (#416)

## [0.1.0-canary.299] - 2026-12-10

### Added

- call board tasks Tasks and give /goal back to Session goals (#417)

## [0.1.0-canary.298] - 2026-12-10

### Added

- deliver Project Operator Profile to Sessions (PROF-1) (#414)

## [0.1.0-canary.297] - 2026-12-10

### Fixed

- settle layer animations before the axe contrast scan (#415)

## [0.1.0-canary.296] - 2026-12-10

### Added

- wire iOS live stream relays, badge and seeded CI (#389)

### Fixed

- wrap picker efforts and give phone controls 44 px targets (#413)

## [0.1.0-canary.295] - 2026-12-10

### Added

- in-place CLI switch, Goal carry and Pi parity (SW1a2) (#408)

## [0.1.0-canary.294] - 2026-12-10

### Added

- harden Antigravity official-CLI ACP read runtime (#412)

## [0.1.0-canary.293] - 2026-12-10

### Fixed

- settle an unknown outcome on an ended Terminal (#410)
- ship the maia-screen sidecar in @maiaos/node (#411)

## [0.1.0-canary.292] - 2026-12-10

### Added

- complete zero-mouse keyboard navigation and focus hygiene (#405)

## [0.1.0-canary.291] - 2026-12-10

### Added

- add per-Session context repartition breakdown and meter (#409)

## [0.1.0-canary.290] - 2026-12-10

### Added

- add OSC 133/7 command blocks and shell hooks (TERM-4a) (#406)
- harden recursive sub-agent trees (AGENT-TREE-1) (#407)

## [0.1.0-canary.289] - 2026-12-10

### Added

- share segmented resource meters and visibility toggle (#404)

## [0.1.0-canary.288] - 2026-12-10

### Added

- immutable multi-binding storage and turn attribution (v154) (#400)

## [0.1.0-canary.287] - 2026-12-10

### Added

- build GitHub-native PR right panel and wire merge & ship (#401)

## [0.1.0-canary.286] - 2026-12-10

### Added

- add maia-screen crate and terminal.screen operation (TERM-3) (#396)

## [0.1.0-canary.285] - 2026-12-10

### Added

- report host CPU utilization in status (#402)
- make the model picker keyboard-first (#403)

## [0.1.0-canary.284] - 2026-12-09

### Fixed

- bind e2e HTTPS front on port 0 and skip front in CLI primitives (#398)
- verify step coverage for stamp reuse and fix local-main fallback (#399)

## [0.1.0-canary.283] - 2026-12-09

### Added

- show read failures and machine health in the sidebar (#390)

## [0.1.0-canary.282] - 2026-12-09

### Added

- give a Session its own panel, list Sessions in the rail (#394)

### Fixed

- stop pre-publish version GETs from poisoning npm 404 cache (#397)

## [0.1.0-canary.281] - 2026-12-09

### Added

- archive and restore Projects (v153) (#393)

## [0.1.0-canary.280] - 2026-12-09

### Changed

- name repeated Session start and wait result types (#395)

## [0.1.0-canary.279] - 2026-12-09

### Fixed

- restore Desktop and Mobile operation parity (#391)

## [0.1.0-canary.278] - 2026-12-09

### Fixed

- stream paired Session attach over the observation socket (#388)

## [0.1.0-canary.277] - 2026-12-09

### Added

- add terminal.wait bounded long-poll operation (#386)

### Changed

- reuse Effect lint syntax traversal (#392)

## [0.1.0-canary.275] - 2026-12-09

### Added

- give a phone the reading canvas and a one-line composer (#381)

## [0.1.0-canary.274] - 2026-12-09

### Changed

- scope llms.txt to tooling and index related-test paths (#387)

## [0.1.0-canary.273] - 2026-12-09

### Added

- persist per-Agent memory Page across Sessions (#385)

## [0.1.0-canary.272] - 2026-12-09

### Added

- ship a Session's work and merge its pull request (#340)

## [0.1.0-canary.271] - 2026-12-09

### Fixed

- refuse sandboxed Codex Sessions whose read denials lie in /tmp (#364)

## [0.1.0-canary.270] - 2026-12-09

### Added

- give the message its own row and show tools as quiet steps (#377)

## [0.1.0-canary.269] - 2026-12-09

### Fixed

- refuse headless answers with exit 77 and clarify CLI and SDK errors (#375)

## [0.1.0-canary.268] - 2026-12-09

### Added

- read a pull request's failed check logs and rerun them (#367)

## [0.1.0-canary.267] - 2026-12-09

### Fixed

- deny the state folder to workers, open Codex untrusted (#360)

## [0.1.0-canary.266] - 2026-12-09

### Fixed

- split node lint into two cached passes under 4 GiB (#376)

## [0.1.0-canary.265] - 2026-12-09

### Added

- add callout, kv and chart blocks and Markdown tables (#374)

## [0.1.0-canary.264] - 2026-12-09

### Added

- restore a Node snapshot onto a fresh Node (REC-1b) (#373)

## [0.1.0-canary.263] - 2026-12-09

### Added

- merge the Page tab into the Project Home with page tabs (#372)

## [0.1.0-canary.262] - 2026-12-09

### Fixed

- let a host-authority Session use the secret it asked for (#370)
- parse Markdown lines and fences in linear time (#371)

## [0.1.0-canary.261] - 2026-12-09

### Fixed

- move the minimatch override to 11.0.10 (#369)

## [0.1.0-canary.260] - 2026-12-09

### Fixed

- keep a bot proposal's decline reason and let the bot read it (#350)
- open the row menu and the Session card at the pointer (#368)

## [0.1.0-canary.259] - 2026-12-08

### Changed

- give the macOS native-host fixture build its own time limit (#365)
- shard the web E2E job and run the Node tests in nine shards (#366)

## [0.1.0-canary.258] - 2026-12-08

### Fixed

- run no install script in an unattended harness update (#361)

## [0.1.0-canary.257] - 2026-12-08

### Fixed

- authorize panel streams by role and guard loopback-only calls (#358)

## [0.1.0-canary.256] - 2026-12-08

### Added

- snooze a Session and mark it unread per person (#341)

## [0.1.0-canary.255] - 2026-12-08

### Added

- let a Session wait on its pull request's events (#359)

## [0.1.0-canary.254] - 2026-12-08

### Changed

- check every migration in one pass, not one replay each (#357)

## [0.1.0-canary.253] - 2026-12-08

### Fixed

- classify browser addresses with the webhook classifier (#356)

## [0.1.0-canary.252] - 2026-12-08

### Fixed

- read the goal and Session past held answers for Pause and Resume (#355)

## [0.1.0-canary.251] - 2026-12-08

### Added

- see, stop and wait on a Session's background jobs (#339)

## [0.1.0-canary.250] - 2026-12-08

### Fixed

- send a continued Claude turn's note as a new message (#353)
- run sandboxed Claude Code commands on Linux hosts (#349)

## [0.1.0-canary.249] - 2026-12-08

### Fixed

- land a model or effort pick after a turn moved the Session on (#351)

## [0.1.0-canary.248] - 2026-12-08

### Fixed

- read the goal past the gate's held answer for Pause (#348)

## [0.1.0-canary.247] - 2026-12-08

### Added

- let a Session arm its own triggers and deliver their wakes (#345)
- create a Node snapshot and preview its restore (#346)

## [0.1.0-canary.246] - 2026-12-08

### Changed

- wait for the decline steer before the Codex turn closes (#347)

### Fixed

- name page authors and routine edits, default a Session's blocks to its own keeper (#342)

## [0.1.0-canary.245] - 2026-12-08

### Fixed

- show the tools a default Session actually has (#344)

## [0.1.0-canary.244] - 2026-12-08

### Changed

- build the rejection fixtures from plainly fake parts (#343)

## [0.1.0-canary.243] - 2026-12-08

### Added

- link repositories and folders to a Project across machines (#331)

## [0.1.0-canary.242] - 2026-12-08

### Added

- wake on check approval, all done, none reported, behind base and merge-queue removal (#335)
- create, list, show and cancel Session triggers (#337)
- inline approval card, bot proposals and connection lifecycle (#336)

### Fixed

- run sandboxed Sessions on a normal Linux host or say why not (#338)

## [0.1.0-canary.241] - 2026-12-08

### Added

- continue a turn a Node restart cut as the same turn (#333)

## [0.1.0-canary.240] - 2026-12-08

### Fixed

- migrate on release use and restore the backup on the way back (#334)

## [0.1.0-canary.239] - 2026-12-08

### Added

- one notifier for every needs-you signal (#332)

## [0.1.0-canary.238] - 2026-12-08

### Added

- pick any of a Project's pages and name who changed one (#330)
- record each context compaction as turn.compacted (#329)

## [0.1.0-canary.237] - 2026-12-08

### Added

- render a must-read's Markdown in the panel (#326)

### Fixed

- give host-authority Sessions the maia-worker Skill (#328)

## [0.1.0-canary.236] - 2026-12-08

### Changed

- drop the snapshot check from the PREPARED stop test (#325)

### Fixed

- keep a followed read from going back to an older answer (#327)

## [0.1.0-canary.235] - 2026-12-08

### Fixed

- follow the Node's changes on the Sessions list and read held tasks with board.task.list (#324)

## [0.1.0-canary.234] - 2026-12-08

### Changed

- confirm a write-pressure stall after a settle (#322)

### Fixed

- batch migrate plan checks and forecast more refusals (#323)

## [0.1.0-canary.233] - 2026-12-08

### Fixed

- keep a hidden Desktop window up to date on a remote Node (#321)

## [0.1.0-canary.232] - 2026-12-08

### Fixed

- wake a Session once for each watched PR event (#320)

## [0.1.0-canary.231] - 2026-12-08

### Added

- find text in a Session's whole history (#318)

## [0.1.0-canary.230] - 2026-12-08

### Fixed

- read the Pause bar again when the Session's goal moves (#319)

## [0.1.0-canary.229] - 2026-12-08

### Added

- edit saved Session tool sets (#316)

## [0.1.0-canary.228] - 2026-12-08

### Fixed

- migrate carries an agent's model and clamps intervals (#317)

## [0.1.0-canary.227] - 2026-12-08

### Added

- let a Session wait on triggers (protocol and Node core) (#313)

### Fixed

- name the argument limit a command line hits (#315)

## [0.1.0-canary.226] - 2026-12-08

### Fixed

- deliver scheduled turns through Session guards (#314)

## [0.1.0-canary.225] - 2026-12-07

### Added

- record usage on each completed turn (WORKBENCH U1) (#304)

## [0.1.0-canary.224] - 2026-12-07

### Added

- put Send, Stop and Resume inside the composer (#307)

### Changed

- judge the fleet heap test by the median of five batches (#312)

## [0.1.0-canary.223] - 2026-12-07

### Added

- warn about disk pressure and notify from Node attention (#309)
- show and open Session worktrees (#311)

## [0.1.0-canary.222] - 2026-12-07

### Added

- one list row for every list (#308)
- move the Node choice out of the sidebar (#310)

## [0.1.0-canary.220] - 2026-12-07

### Added

- send a routine's prompt into a chosen Session (#249)
- put model and effort in the Session composer (#305)
- report Node host pressure across the fleet (#306)

## [0.1.0-canary.218] - 2026-12-07

### Added

- open a Session or Project in a local editor (#303)

## [0.1.0-canary.217] - 2026-12-07

### Added

- recover from provider usage limits (#302)

## [0.1.0-canary.216] - 2026-12-07

### Added

- show live blocks on Project Pages (KNOWLEDGE K2) (#300)

## [0.1.0-canary.215] - 2026-12-07

### Added

- add the right dock's Tools menu, tool keys and layout commands (#301)

## [0.1.0-canary.214] - 2026-12-07

### Added

- pick a Session's tools and MCP servers (#295)

## [0.1.0-canary.213] - 2026-12-07

### Added

- search GitHub repositories when creating a Project (#281)

## [0.1.0-canary.212] - 2026-12-07

### Fixed

- resume stopped sessions when sending a message (#299)

## [0.1.0-canary.211] - 2026-12-07

### Added

- add the read-only Session panel (#298)

### Fixed

- hold the node start test's clock while a status read runs (#296)

## [0.1.0-canary.210] - 2026-12-06

### Added

- show each harness's copy of Maia's own skills (#293)
- list must-read texts in the panel's Inbox and mark them read (#294)
- finish a Claude Code sign-in with the code at a hidden prompt (#291)

## [0.1.0-canary.209] - 2026-12-06

### Added

- a Session's card over its rows, with its Node, harness and model (#289)

## [0.1.0-canary.208] - 2026-12-06

### Added

- remove the in-app menu bar; the launcher runs every command (#290)
- let Sessions write Project Pages (KNOWLEDGE K1) (#292)

### Fixed

- hold list corrections while a finger drags the list (#266)

## [0.1.0-canary.207] - 2026-12-06

### Fixed

- patch transitive packages with open advisories (#269)

## [0.1.0-canary.206] - 2026-12-06

### Added

- sign a new Claude Code account in with a pasted code (#287)

## [0.1.0-canary.205] - 2026-12-06

### Added

- build the macOS menu bar from the page's command table (#275)
- take a gateway's key in the Desktop's native sheet (#286)

### Fixed

- show the goal chip and the model in every chat a Session holds (#284)

## [0.1.0-canary.204] - 2026-12-06

### Changed

- change driver files through descriptors and wipe the stand-in credential (#283)
- repeat the start, attach and menu loops in place (EFFECT-MAX) (#285)

### Fixed

- keep the sidebar's width on every page (SIDEBAR-STABLE) (#278)
- escape every slash of a package name in registry URLs (#282)

## [0.1.0-canary.203] - 2026-12-06

### Added

- show the app and Node version and build in About (APP-LIFECYCLE 1) (#274)
- add a gateway account from Settings without its key (#264)
- black and white channel icons with Nightly and Dev bands (#280)

### Changed

- pin canary.196's notes to the four pull requests it shipped (#271)
- repeat the same-repository check where release code runs (#276)
- check the development front's certificate instead of skipping TLS checks (#279)

### Fixed

- read command edges, padding and deletion flags in linear time (#277)

## [0.1.0-canary.202] - 2026-12-06

### Fixed

- move Tauri to 2.13 for the glib and cookie advisories (#268)
- give worktree dev builds their own identity, fail closed (#272)
- keep Open Inbox on the Inbox page from going back twice (#273)

## [0.1.0-canary.201] - 2026-12-06

### Added

- mark a listed Session's goal and count its working sub-agents (#265)

### Fixed

- give each canary release its own changelog entry as notes (#270)
- record a Node the updater holds back, so apply can preview it (#257)

## [0.1.0-canary.200] - 2026-12-06

### Added

- let a paired operator add a loopback gateway by its key's variable (#261)
- refuse any new environment read, naming the config key (CONFIG-ONE 2) (#240)

### Changed

- repeat bounded loops in place (EFFECT-MAX) (#252)

### Fixed

- keep open layers and a pending Back out of history entries (#267)

## [0.1.0-canary.199] - 2026-12-06

### Added

- keep a profile's files under runtime.root (CONFIG-ONE 1) (#231)
- show a CLI's existing install and login, read-only (#254)
- drive Session pages through an external automation CLI (#262)

## [0.1.0-canary.198] - 2026-12-06

### Added

- print a dev Node's checkout in maia status (#259)
- lead a machine's page to its CLI setup (#245)

### Changed

- drop plan-like sections from four contributing and operations pages (#258)

### Fixed

- name a Node on another build instead of an unavailable one (#260)
- one history entry per move, and Back closes open layers (#263)

## [0.1.0-canary.197] - 2026-12-06

### Added

- source-control status through the person's gh (SOURCE-CONTROL) (#251)
- run Maia from a worktree with pnpm dev:self and mark the dev build (#243)
- run pnpm dev:desktop as the Dev app on the worktree's profile (#253)
- print a worktree's shell exports with pnpm dev:worktree env (#256)
- sign a new Codex account in from Settings (#244)
- question and queue chips that jump to what they name (#247)

### Fixed

- say when a parent's Node cannot read its child's Node (#248)
- open chats at the end in WebKit and hold rows as they arrive (#250)
- hold a migrating release on macOS before the drain and stop (#255)

## [0.1.0-canary.196] - 2026-12-06

### Added

- carry an agent's goal, effort and home Session in a migration file (#228)
- install or update a coding CLI from Settings (#242)
- a goal chip over a Session's composer, editable in place (#246)

### Fixed

- let a woken worker read its own children's turns (#241)

## [0.1.0-canary.195] - 2026-12-06

### Added

- mirror a person's goal change into the harness /goal (#238)

### Fixed

- detect a Codex sign-in with an API key again (#239)

## [0.1.0-canary.194] - 2026-12-06

### Fixed

- let a spawn name the child's Connection, a gateway among them (#237)

## [0.1.0-canary.193] - 2026-12-06

### Fixed

- a routine may fire every 5 minutes (#236)
- adopt the UIScene life cycle so the shell launches on iOS 27 (#234)

## [0.1.0-canary.192] - 2026-12-06

### Fixed

- refuse a paired --no-start move before any write (#233)
- migrate plan forecasts what apply will refuse (#232)
- imported routines arrive paused (#235)
- signing out of the iOS shell forgets its pairing (#226)
- keep the frame in view when an on-screen keyboard opens (#230)

## [0.1.0-canary.191] - 2026-12-06

### Fixed

- keep Codex from writing the person's config on launch (#223)

## [0.1.0-canary.190] - 2026-12-06

### Added

- the new Maia mark across desktop, web and iOS (#224)

### Changed

- run the iOS shell's Maestro flows on a hosted macOS runner (APP-2.7) (#221)
- a send the page retries after a 409 is not a failed operation (#229)

### Fixed

- keep a hidden Desktop app current (SYNC-HIDDEN) (#227)
- log one warning when an operation answers 500 or its handler dies (#225)

## [0.1.0-canary.189] - 2026-12-06

### Fixed

- review follow-ups to the iOS shell pairing and reload fix (#222)

## [0.1.0-canary.188] - 2026-12-05

### Added

- show a must-read text to the person (MUSTREAD-1) (#211)

### Fixed

- one refused item no longer blocks the rest of a migration (#220)

## [0.1.0-canary.187] - 2026-12-05

### Added

- update a macOS Node through launchd with a crash watch and per-profile updater files (D-297) (#216)

### Fixed

- forget a refused pairing and reload a dead web view (#219)

## [0.1.0-canary.186] - 2026-12-05

### Changed

- remove the roadmap and its tooling (#213)
- run the Node tests in seven shards so a PR run stays under 8 minutes (#217)

### Fixed

- the Codex stand-in saves a thread whole, so a history read never fails mid-turn (#218)

## [0.1.0-canary.185] - 2026-12-05

### Changed

- refresh the shard weights so the Node shards finish together (#215)

### Fixed

- registry parity skips the web dev server's build folder (#214)

## [0.1.0-canary.184] - 2026-12-05

### Added

- show a Project's page and its history in a Page tab (PROJECT-PAGES P7) (#205)

### Changed

- remove private planning and agent-local files (#204)

### Fixed

- a Session messages any Session of its own Project (B4) (#210)
- name the maia-worker Skill in a Codex worker's instructions (#212)

## [0.1.0-canary.183] - 2026-12-05

### Fixed

- let a lone --base take the Project's remembered harness (#208)
- a # or ~ mention carries the exact id to the agent (B9) (#207)
- a write in a shell waits as long as its native confirmation (B7) (#209)

## [0.1.0-canary.182] - 2026-12-05

### Added

- answer a Session's secret request in the Maia app (SECRET-REQUEST) (#200)
- read a Project's pages and their history (PROJECT-PAGES P5) (#201)

### Fixed

- wake a Session that receives a message (B4) (#203)
- a message removed from the queue never marks its Session failed (N2) (#206)

## [0.1.0-canary.181] - 2026-12-05

### Added

- one-command iOS simulator build and Maestro flows (APP-2.7) (#202)

## [0.1.0-canary.180] - 2026-12-05

### Added

- apply and verify a migration file (MIG-1c, MIG-1d) (#198)

### Fixed

- resume a Session no turn reached as a new conversation (#199)

## [0.1.0-canary.179] - 2026-12-05

### Fixed

- read a CLI's sign-in against the account a Session runs on (#197)
- leave a Session waiting on a person for the answer, not an auto-resume (#174)

## [0.1.0-canary.178] - 2026-12-05

### Fixed

- list past the first page of Projects and Workspaces (#196)

## [0.1.0-canary.177] - 2026-12-05

### Added

- show one status per coding CLI in Settings, the picker and the machine page (#195)

### Fixed

- pin bubblewrap's sandbox vector and refuse hosts that cannot run it (P1-18-FU) (#194)

## [0.1.0-canary.176] - 2026-12-05

### Added

- search every Node from the SDK, CLI and Desktop web (#190)

## [0.1.0-canary.175] - 2026-12-05

### Added

- fail a generator or stream loop that starts itself again (EFFECT-MAX) (#193)

### Changed

- split ROADMAP.md into one file per row (ROADMAP-SPLIT) (#189)

### Fixed

- name the in-place model and effort change when a coding Session's switch is refused (#192)

## [0.1.0-canary.174] - 2026-12-05

### Added

- change a running Session's model and effort in place (MODEL-3) (#165)

### Fixed

- run Project setup on a shipped Node, in the vouched bubblewrap (PROJECT-SETUP-SHIPPED) (#188)

## [0.1.0-canary.173] - 2026-12-05

### Added

- record each change set's local loop time (DX-3.1) (#185)

### Changed

- pin the operation, usage, leaf and tool lists as sorted files (DIGEST-SORTED) (#181)

### Fixed

- make the macOS-only test failures host-independent (DX-HOST-1) (#187)
- bump effect to 4.1.7 so a retrying watch keeps no memory (#186)

## [0.1.0-canary.172] - 2026-12-05

### Added

- run the tests a change relates to before a push (PREPUSH-CONTRACT) (#183)

### Fixed

- name the Node restart a fenced vendor approval needs (#184)

## [0.1.0-canary.171] - 2026-12-05

### Added

- reach a paired Node by name over HTTP (FED-1) (#177)

### Fixed

- send once more when a restart moved the Session's revision (#182)

## [0.1.0-canary.170] - 2026-12-05

### Changed

- quarantine flaky tests by name and report flakes per commit (#176)

### Fixed

- write Pi records in chunks the process host takes (#173)
- answer a history read of a gateway Session of any harness (HISTORY-GATEWAY) (#178)
- read Codex MCP server names from config, not their catalogs (#179)
- replay a retried secret set under its first command ID (#175)

## [0.1.0-canary.169] - 2026-12-05

### Changed

- keep each executor's replay launches in one file (#172)

### Fixed

- exit 75 when a session create batch is refused (#171)
- record every secret use, even when the Node stops mid-request (SECRET-USE-DURABLE) (#168)
- keep a refusal over a turn that ends in the same instant (#170)

## [0.1.0-canary.168] - 2026-12-05

### Added

- wake a parent at once when its child on another Node settles or asks (SELF-3f) (#163)

### Changed

- add repeatable client memory runs (#164)
- accept a size change from the pull request description (#167)

### Fixed

- hand off each turn once and mark the handoff in history (#158)
- resubscribe in place so long-lived streams keep no memory (#166)
- repeat bounded waits in place so long waits keep no memory (#169)

## [0.1.0-canary.167] - 2026-12-05

### Added

- give agents session_search, scoped to their own Project (SEARCH-ALL-NODES) (#156)

### Fixed

- name the source commit a canary was built from (#157)
- leave a model the account's provider refused out of its model list (#159)
- let pnpm 12 install a release by pinning its pnpm (#162)

## [0.1.0-canary.166] - 2026-12-05

### Added

- deliver a set secret to one origin with a one-use reference (SECRET-REQUEST) (#138)

### Fixed

- find the Node's own CLI in pnpm 11 global installs (#155)

## [0.1.0-canary.165] - 2026-12-05

### Fixed

- let a Claude worker call a tool group in the turn that loads it (#153)

## [0.1.0-canary.164] - 2026-12-05

### Added

- hand a kept question's answer to an agent that never asks again (RCV-1e) (#152)
- search Sessions on every registered Node (SEARCH-ALL-NODES) (#154)

## [0.1.0-canary.163] - 2026-12-05

### Changed

- never hold a keychain unlock prompt on a person's Mac (#148)

### Fixed

- hold a stdin chunk in the process host until the target drains (#149)
- let the shell fill the window, with one line on each edge (#151)
- keep sandboxed Codex workers out of the shared /tmp (#150)

## [0.1.0-canary.162] - 2026-12-05

### Fixed

- write a Codex turn with an image in chunks the process host takes (#147)
- read a Claude Session's history from its own account (#146)

## [0.1.0-canary.161] - 2026-12-05

### Changed

- tick DX-4.1 on hosted runners and point DoD ticks at #28 (#145)

### Fixed

- read a Session's history from its own account's folder (#144)

## [0.1.0-canary.160] - 2026-12-05

### Fixed

- give each Session search hit its own snippet (#142)

## [0.1.0-canary.159] - 2026-12-05

### Fixed

- keep one runtime folder for a worktree's dev Node (#140)

## [0.1.0-canary.158] - 2026-12-05

### Added

- Session credential through a private file, worker tools for host Sessions (G1) (#135)

## [0.1.0-canary.157] - 2026-12-05

### Fixed

- wake no parent for a cut turn the Node resumes (RCV-1d) (#141)

## [0.1.0-canary.156] - 2026-12-05

### Fixed

- keep every linked worktree off the default Node (#137)

## [0.1.0-canary.155] - 2026-12-05

### Added

- give each Session a Node-owned headless browser (BROWSER-1) (#129)
- add a lab soak that drives Nodes like a team and watches their health (#134)

### Fixed

- refuse a secret request up front when the store cannot hold it (#133)
- let an HTML preview's full screen take the window again (#136)

## [0.1.0-canary.154] - 2026-12-05

### Fixed

- start a fork idle and hand its first message the history (#130)

## [0.1.0-canary.153] - 2026-12-05

### Added

- run a cut turn's resume note before a queued message (RCV-1c) (#132)

## [0.1.0-canary.152] - 2026-12-05

### Added

- show working Sessions apart on the Inbox page (#128)
- show a recovering Session as Recovering (RCV-1b) (#127)
- attach HTML pages and SVG drawings and show them sandboxed (HTML-ATTACH) (#126)

### Fixed

- give the Failed mark the ui danger tint's text role (#131)

## [0.1.0-canary.151] - 2026-12-05

### Added

- let a Session propose a fork or switch a person confirms (#125)

### Changed

- publish a Session's first stream records at once (#124)

## [0.1.0-canary.150] - 2026-12-05

### Added

- wait for a started Session to run (RCV-1a2) (#123)

## [0.1.0-canary.149] - 2026-12-05

### Added

- run a Session's harness commands from the app's composer (#122)

## [0.1.0-canary.148] - 2026-12-05

### Added

- wait for a resumed Session to run (RCV-1a) (#121)
- give Sessions their Project's routine reads as tools (#120)

## [0.1.0-canary.147] - 2026-12-05

### Fixed

- reach Done in the phone picker and name wrong routine fields (#119)

## [0.1.0-canary.146] - 2026-12-05

### Added

- give a child a goal and definition of done, updated by steer (#107)

## [0.1.0-canary.145] - 2026-12-05

### Added

- archive a Session from the Inbox in one click (#118)

### Changed

- attach a Maia Nightly macOS disk image to every canary (#108)

## [0.1.0-canary.144] - 2026-12-05

### Added

- restore an archived Session (UNARCHIVE-1) (#116)

## [0.1.0-canary.143] - 2026-12-05

### Changed

- migrate the Session grant fixture's schema once per file (#117)

## [0.1.0-canary.142] - 2026-12-05

### Added

- mark compactions and command lines in Session history (#114)
- give Stable, Nightly and Dev their own app identity (#112)
- list a Project's own commands and open Session commands to the app (#113)

## [0.1.0-canary.140] - 2026-12-05

### Added

- link a Session's pull requests by address and unlink them (#102)

### Fixed

- give Claude worker Sessions the repository's instructions and commands (#111)
- remove test temporary folders on a signal or kill (#115)

## [0.1.0-canary.139] - 2026-12-05

### Fixed

- give every checkout its own port block on first use (#110)

## [0.1.0-canary.138] - 2026-12-05

### Changed

- build the publish packages and the web app through one turbo run, cache off (NPM-OPT-2) (#24)

## [0.1.0-canary.137] - 2026-12-05

### Added

- print the description's trailer paragraph (DX-7) (#11)

## [0.1.0-canary.136] - 2026-12-05

### Added

- search Sessions by title and message text (#101)

## [0.1.0-canary.135] - 2026-12-05

### Added

- retry, edit and fork from any message (#106)

## [0.1.0-canary.134] - 2026-12-05

### Added

- send now, edit and remove a queued message in the composer (#105)

## [0.1.0-canary.133] - 2026-12-05

### Added

- let agents work a child's queue, and promote as a steer (#103)

## [0.1.0-canary.132] - 2026-12-05

### Added

- act on a Session from its row and settle the Inbox in the app (#100)

## [0.1.0-canary.131] - 2026-12-05

### Fixed

- name why a Session create is refused (#98)
- read the GitHub tab through the Project's own Workspace (#99)

## [0.1.0-canary.130] - 2026-12-04

### Changed

- answer several questions on Claude and Codex Sessions (#97)

## [0.1.0-canary.129] - 2026-12-04

### Fixed

- give every Session the synced Skills of its Node (#95)

## [0.1.0-canary.128] - 2026-12-04

### Added

- mark the option a worker recommends (#94)

## [0.1.0-canary.127] - 2026-12-04

### Changed

- render long lists through one windowed list (#96)

## [0.1.0-canary.126] - 2026-12-04

### Added

- record parent wakes under event subscriptions (SUB-1) (#65)

## [0.1.0-canary.125] - 2026-12-04

### Added

- add a GitHub tab to the Project view (#93)

## [0.1.0-canary.124] - 2026-12-04

### Fixed

- start a fork or switch and hand it the conversation (#89)
- let a Codex parent stop its own child (#92)

## [0.1.0-canary.123] - 2026-12-04

### Added

- read a Workspace's GitHub pull requests and issues (#90)

### Changed

- drive the agent collaboration primitives end to end (#82)

## [0.1.0-canary.122] - 2026-12-04

### Fixed

- hold a host-authority Codex Session's questions and approvals for a person (#91)

## [0.1.0-canary.121] - 2026-12-04

### Added

- wake a parent when its child on another Node settles or asks (#87)

### Changed

- measure how long lists load in every client (#88)

### Fixed

- resolve the Node's own maia first for every Session (#85)

## [0.1.0-canary.120] - 2026-12-04

### Added

- wake a Session when its own background work ends (#86)

## [0.1.0-canary.119] - 2026-12-04

### Fixed

- say when the maia a Session runs is broken or another version (#83)

## [0.1.0-canary.118] - 2026-12-04

### Fixed

- run the worker MCP server from the Node's own CLI (#80)

## [0.1.0-canary.117] - 2026-12-04

### Changed

- keep the bundle copy's status run off the developer's Node (#84)

## [0.1.0-canary.116] - 2026-12-04

### Added

- Project Pages contract, SDK and store (P1 to P3) (#79)

### Changed

- gate starting a Session with an E2E journey and a doctor smoke (#75)

### Fixed

- give host-authority Sessions Maia's worker MCP server (#78)

## [0.1.0-canary.115] - 2026-12-04

### Added

- pick and switch a vendor executor's model (MODEL-2) (#76)
- compact a Codex Session on demand with Codex's own compaction (#74)
- host the web export in an iOS shell (IOS-0..IOS-4) (#68)

## [0.1.0-canary.114] - 2026-12-04

### Fixed

- give host-authority Codex its Project instructions (#77)

## [0.1.0-canary.113] - 2026-12-04

### Added

- update card and shell update commands behind an update source (#66)

## [0.1.0-canary.112] - 2026-12-04

### Added

- list and add the repositories the Node found (PRJ-DISC-w1) (#55)

## [0.1.0-canary.111] - 2026-12-04

### Fixed

- install a kept Node's missing service and never start a child beside one (#73)

## [0.1.0-canary.110] - 2026-12-04

### Added

- install and update Claude Code or Codex with npm (#70)

## [0.1.0-canary.109] - 2026-12-04

### Added

- show each Session only the tools its facts need (TS-1) (#67)

## [0.1.0-canary.108] - 2026-12-04

### Added

- install and start the bundled Node on first open (#46)

### Fixed

- close composer attachment edges from #64 review (#71)

## [0.1.0-canary.106] - 2026-12-04

### Fixed

- give the run's user manager the scratch home's config folder (#69)

## [0.1.0-canary.105] - 2026-12-04

### Added

- a person's Session orchestrates, children create children (D-480) (#58)

## [0.1.0-canary.104] - 2026-12-04

### Added

- attach images in the chat composer (#64)

## [0.1.0-canary.103] - 2026-12-04

### Fixed

- download release files from the public address (#62)

## [0.1.0-canary.102] - 2026-12-04

### Added

- answer up to four worker questions at once (TP-11) (#61)

## [0.1.0-canary.101] - 2026-12-04

### Added

- one status tone mapping for every status (#48)

### Changed

- run every check when the scope job does not succeed (#63)

## [0.1.0-canary.100] - 2026-12-04

### Added

- find the Git repositories on a Node's machine (PRJ-DISC-r1) (#53)

## [0.1.0-canary.99] - 2026-12-04

### Added

- fold and open the Sessions groups on a Project's Home (#60)
- move a Project's Agents and Routines to an Automation tab (#59)
- pause, resume and show a Session's state in the chat (#56)

### Fixed

- follow the change stream in the Sessions tree and Settings (#50)

## [0.1.0-canary.98] - 2026-12-04

### Added

- say why a Project's Sessions and Agents wait on you (#57)

### Fixed

- make New Project in the sidebar add a repository (#47)

## [0.1.0-canary.97] - 2026-12-04

### Changed

- require GitHub noreply addresses on every commit a change adds (#45)
- close outside contributions and use issue forms (#52)

## [0.1.0-canary.96] - 2026-12-03

### Fixed

- read window focus only when a read runs (#54)

## [0.1.0-canary.95] - 2026-12-03

### Changed

- install the browsers' system packages from a cache (#38)

## [0.1.0-canary.94] - 2026-12-03

### Added

- wake the parent on a child's question or approval (#44)

## [0.1.0-canary.93] - 2026-12-03

### Fixed

- re-send the goal after an executor compaction (#43)

## [0.1.0-canary.92] - 2026-12-03

### Fixed

- keep launch output budgets within the host limit (P1-1) (#41)

## [0.1.0-canary.91] - 2026-12-03

### Fixed

- show a Session without --base as read-only (#39)
- start only the maia-node of this CLI's version (#42)

## [0.1.0-canary.90] - 2026-12-03

### Fixed

- tell workers the Git directory is read-only (#40)

## [0.1.0-canary.89] - 2026-12-03

### Fixed

- run Claude workers on the CLI's own endpoint, sandbox kept (#34)

## [0.1.0-canary.88] - 2026-12-03

### Changed

- take the newest @vllnt releases (#36)

### Fixed

- accept hyphenated package tarballs in SHA256SUMS (#37)
- accept a symlinked PATH directory in the executor probe (#35)

## [0.1.0-canary.86] - 2026-12-03

### Changed

- scan the release tarballs on pull requests, split the quality job and run the Node tests in six shards (#31)
- give the macOS process host tests a 30 s limit (#33)

## [0.1.0-canary.84] - 2026-12-03

### Added

- switch the shell between Nodes, per-Node Sessions (#32)

## [0.1.0-canary.83] - 2026-12-03

### Added

- render html an agent writes live in a sandboxed frame (HTML-2) (#21)

## [0.1.0-canary.82] - 2026-12-03

### Added

- start this machine's Node from maia node start (UXF-11-r1) (#16)
- send a Session message now or queue it, and promote or edit a queued one (DLV-1) (#23)
- carry the HTML pages an agent writes as html items in the Session stream (HTML-1) (#22)
- wake an opted-in parent when a child turn ends (#25)

### Changed

- measure the onboarding budget of the quick start (ONB-K) (#19)

### Fixed

- make a refused observation final and an unsent shell request offline, and close the SDK coverage gaps (D-449, COV-SDK) (#14)
- start a host-authority Session in a worktree of its repository (SELF-FU4) (#26)
- fold the Node's test runtime root out of a release build (#30)

## [0.1.0-canary.81] - 2026-12-02

### Added

- default a Session create to the Project's last-used harness and account (UXF-8-r1) (#17)

## [0.1.0-canary.80] - 2026-12-02

### Fixed

- resume a Codex thread whose history exceeds one exchange, and log why a resume try failed (#27)

## [0.1.0-canary.79] - 2026-12-02

### Changed

- keep only rows built and proven in this repository (#29)

## [0.1.0-canary.78] - 2026-12-02

### Added

- adopt a CLI's own endpoint config in maia setup (SELF-0) (#20)

## [0.1.0-canary.77] - 2026-12-02

### Added

- register the repository as a Project and grant it each account in maia setup (ONB-1) (#18)

### Changed

- add public repository data rules (#5)
- refuse history not rooted at the public root commit (#12)
- run every job on GitHub-hosted runners only (#13)

### Fixed

- clear the five hosted-runner failures on main (#15)

## [0.1.0-canary.76] - 2026-12-02

### Fixed

- stop reading a package patch path as an address in the public check (PUB-ADDR) (#761)
- give a host-authority Session's tree the host memory cap (SELF-FU12) (#763)

## [0.1.0-canary.75] - 2026-12-02

### Changed

- wait for npm and install the release in one job (#762)

## [0.1.0-canary.74] - 2026-12-02

### Fixed

- print only the Node's own answers as its refusal message (SELF-FU1b) (#759)

## [0.1.0-canary.73] - 2026-12-01

### Fixed

- refuse a disabled executor account as a configuration to fix, not a conflict (SELF-FU10) (#758)

## [0.1.0-canary.72] - 2026-12-01

### Added

- add the grok-cli executor on the generic ACP adapter (H4 slice 3) (#757)

## [0.1.0-canary.71] - 2026-12-01

### Added

- add the antigravity executor on the generic ACP adapter (H4 slice 2) (#756)

## [0.1.0-canary.70] - 2026-12-01

### Fixed

- show the Node's refusal message on session create and start (SELF-FU1) (#755)

## [0.1.0-canary.69] - 2026-12-01

### Added

- run ACP agents through one generic adapter (H4 slice 1) (#753)

## [0.1.0-canary.68] - 2026-12-01

### Added

- name the Skill digest command for what it serves (SEC-2c) (#749)

### Fixed

- remove the Node setting aliases that ended at canary 65 (CFG-1b) (#754)

## [0.1.0-canary.66] - 2026-12-01

### Added

- pick the model and effort per Session on a vendor executor (MODEL-1) (#752)

## [0.1.0-canary.65] - 2026-11-30

### Added

- take color and spacing tokens from @vllnt/ui-core (T1) (#307)
- rebuild, swap and roll back the app from a followed branch (D1) (#304)
- run a Project Agent from a Routine and continue its home Session (A1, A2) (#312)
- move a Session to another Node from its last summary (S1) (#313)
- show Workspaces, Projects and Sessions in a Desktop sidebar (D2) (#314)
- require a usage or a written exemption for every request method (C1) (#317)
- track and gate the five ship-velocity metrics (DX-BASE, DX-GATE) (#321)
- refuse the fast gate below 8 GB available and base dev worktrees on origin/main (G2) (#323)
- fail closed on deployment-specific identifiers (GEN) (#325)
- fail a harness-name literal outside the adapters and the registry (H1a) (#326)
- register executors by id with declared capabilities (H1a) (#328)
- show every Node's reachability, load and Sessions in one fleet view (N1) (#330)
- steer by interrupt and restart and fork by context handoff (H1b) (#331)
- reach a Node over a private network with Maia authentication (N2, parts A and B) (#332)
- connect a client through a Node's reach listener and prove the CLI suite over it (N2, part C) (#335)
- validate config.toml with one schema and delete the unwired config document (CFG-1a) (#346)
- write the changelog at each canary tag and check it in CI (DOCS-1c) (#347)
- list executors with their connections and switch a Session (H6-CLI, slice 1) (#349)
- roll back to the last good release after a crash loop and report what was written (ZU1c) (#350)
- add the 28 experience stories, their verifiers and bench:lint (AX-1a) (#351)
- add the agent work board model and migrate the Run ledger tasks onto it (BRD-1a) (#352)
- resolve one profile setting and derive the agent directory (CFG-1c) (#353)
- lint the command grammar and give each concept one spelling (CLI-1a) (#354)
- report whether a queued-message cancel won the race with dispatch (QCAN) (#355)
- add the executor replay kit and the test executor (H3, slice 1) (#356)
- warn, then refuse new work before host memory runs out (MEM) (#357)
- refuse an unsupported protocol version with an update prompt (ZU1e) (#358)
- give every two-phase command --dry-run, --confirm-stdin and --yes (CLI-1b) (#359)
- add the adapter interface and the Maia adapter (AX-1b) (#360)
- compile test hooks out of release builds and scan the tarballs for them (CFG-1d) (#362)
- pair clients with one-time codes and scoped credentials (N3) (#361)
- resume a Session cut by a hard stop with a note, at most three times an hour (ZU1d) (#373)
- honor the configured proxy and CA, add log and telemetry settings (CFG-1f) (#363)
- make turn steer a two-phase operation (S6) (#372)
- collect each benchmark run in schema maia.bench/v1 (AX-1c) (#376)
- attach the docs bundle, changelog and index to each canary (DOCS-1d) (#368)
- link, read and watch pull requests through a GitHub App Connection (PR1) (#384)
- move the Node policy into [node] of config.toml with deprecated aliases (CFG-1b) (#367)
- merge every connected Node's events into one live stream (N5) (#380)
- pause, resume and roll back Node updates from the CLI and MCP (U1-CLI) (#375)
- add the shared web UI and the local panel build over client-core (APP-2.2a) (#393)
- keep a Terminal's tree through a lost control connection and attach again with a lease token (ZU1a-1) (#374)
- stage session move so a failed archive never runs the Session twice (S1-SAFE) (#379)
- fail a pull request that misses a harness registration point (H7) (#383)
- set, show, update and clear a Session goal and deliver it to the executor (GOAL-1a, GOAL-1b minimal) (#398)
- add the screen registry, typed client and command helpers for the panel screens (APP-2.2c) (#396)
- native turn steer for the Claude Code and Codex executors (S6n) (#401)
- add the local panel Routines, runs, create and import screens (APP-R) (#406)
- run quick checks before a push and leave builds and tests to CI (#411)
- serve the local panel on loopback with a two-factor browser session (APP-2.3r) (#394)
- make the CI result job the one required merge gate (#416)
- quarantine a flaky test with an owner, an issue and an expiry (#417)
- report usage readings per connection and test executors on two Nodes (H6-CLI, slice 2) (#377)
- read a gateway key from a Node environment variable (PVL-1m) (#422)
- judge PR CI time against its target (DX-IMPROVE-1) (#431)
- install a helper unit beside the Node unit (ZU1a-2) (#428)
- wait for idle Sessions before the updater restarts a Node (ZU1b-1) (#434)
- add the local panel Sessions, steer, goal and Agents screens (APP-S) (#419)
- Agent and target in New routine, and the APP-R review follow-ups (#437)
- adopt a Terminal from a helper that kept its lease (ZU1a-3a) (#444)
- fork a Session at a turn into its own worktree after a preview (S7) (#378)
- show each Node's version and update state in node list (U1-LIST) (#442)
- launch a Terminal under a lease and adopt it in the process manager (ZU1a-3b-1) (#448)
- ship the local panel inside the Node package (APP-2.3p) (#435)
- attach files to a turn with a size cap and a type allow-list (S8) (#370)
- record kept Terminals and keep them at shutdown (ZU1a-3b-2a) (#450)
- carry the local panel in a remote install (APP-2.3q) (#445)
- sync a digest-pinned skills set per Workspace (X1, slice 1) (#385)
- adopt kept Terminals when a Node starts (ZU1a-3b-2b) (#455)
- start a Routine from a signed inbound trigger call (B5) (#423)
- routine event schedules, runs list and portable import (DF-E) (#447)
- name the branch of a coding Session's worktree (DF row D) (#439)
- serve on the same loopback port after a restart (ZU1a-4a) (#461)
- admit one configured https origin on the loopback panel (#468)
- add the Maia web app on the shared design system (apps/web scaffold) (#471)
- keep a Terminal's helper in the helper unit (ZU1a-3c) (#457)
- preview where a Session can run before the person picks the Node (N4) (#381)
- describe every request method with one exposure field (B2) (#369)
- require acceptance trailers in the pull request description (D-289) (#460)
- expose a Session's parent and filter the list by it (#472)
- three-pane layout: projects tree, major Session, Threads and Details (#474)
- give a person one inbox per Node and a merged view over every connected Node (IN1) (#424)
- give each Project one versioned instructions document that every Session receives (PRJ-1a) (#426)
- keep an open approval across a Node restart (ZU1a-4b) (#478)
- claim board tasks on a lease with compare-and-set settles (BRD-1b) (#438)
- restart a Node that stays busy once a cap has passed (ZU1b-2) (#480)
- post, reply, read and show board threads (BRD-1m) (#482)
- list the board tasks each Session holds and teach the worker Skill the board (BRD-1h, BRD-1o) (#485)
- board task dependencies, plans, assign, promote and needs replace (BRD-1c, BRD-1n) (#486)
- keep a Terminal's output whole across adoption (ZU1a-3d) (#490)
- answer a client in the protocol version it spoke (ZU1e) (#495)
- Project knowledge files (PRJ-1b) (#488)
- serve the web app through a front proxy and two colours with maia-web-swap (WU1) (#501)
- add the Updates page (WU2 slice 1) (#512)
- ship the web app as a digest-checked release file (WU3-3) (#513)
- sync skills across named Nodes from the CLI (X1) (#514)
- bind every MCP tool call from its feature descriptor (B1) (#494)
- once and interval routine schedules with named clock changes (A6) (#505)
- update check and update policy (WU3-1) (#516)
- show the Node's usage meters in the sidebar (#521)
- add the local panel Inbox for approvals (APP-2.4d) (#454)
- spawn a child Session on any executor and Node (A7) (#504)
- add the local panel Skills screen (APP-2.4b) (#458)
- install a release on one Node on request (WU3-2) (#525)
- put the web app of a release live from the updater (WU3-4) (#527)
- notify of a new Inbox request with its id only (APP-2.4e) (#456)
- name-only secret requests and a confirmed secret set (SEC) (#518)
- hand an update's install to the release it installs (ZU1a-2b) (#528)
- refuse a phase exit that records no local loop time (DX-GATE-1) (#530)
- confirm and contain Project setup scripts (D8-RT) (#493)
- show the update check and set the update policy on Updates (WU2) (#532)
- create a Session from the sidebar's New Session dialog (#533)
- start a Session with its first message from New Session (#535)
- serve a remote MCP endpoint and add bot principals (B3) (#523)
- pass declared native commands through to a Session's executor (X2a) (#537)
- cap the depth, fan-out and concurrency of spawned child Sessions across Nodes (CAP) (#541)
- browser-callable reads for a paired panel session and the signed-in person in context.show (WEB-R1) (#542)
- route a bot's change to its person's inbox for confirmation (B4) (#543)
- run a contained precheck before a schedule fire (A6b) (#548)
- Maia goals with a numbered DoD and parent-only done (X2b) (#551)
- browser stream relay and NodeChangeSource for live updates (G01) (#553)
- goal-drift detection rules, a per-minute sweep and drift events (DRIFT) (#556)
- read a Session's Git status, a Workspace's branches and its code host (WT-a) (#558)
- send goal drift as signed hook kinds and on the fleet stream (DRIFT) (#561)
- retry a child's cancel, mark a silent child orphaned and reconcile it (D-SPAWN) (#562)
- refuse a canary report that leaves ship metrics unmeasured (DX-SHIP-1) (#564)
- open one goal_drift inbox item per Session while a stall or drift holds (DRIFT) (#566)
- refuse a child role or goal budget wider than its parent's (D-SPAWN, D-363) (#568)
- pause a Session and its agents behind a person's confirmation (DRIFT) (#569)
- fail an operation that misses a surface without a named reason (PAR-1) (#570)
- list a machine's harness CLIs with maia executors detect (SP-R1) (#574)
- take a recorded local canary to 2 test Nodes by the updater's install step and make its report with one command (DX-SHIP, DX-SHIP-1) (#578)
- expose the web UI's Node reads to the Desktop bridge (DW2 reads) (#580)
- serve the native shell transport and stream relay from the SDK (DW1) (#581)
- read and start the shell's Node and report ready through the SDK (DW1b) (#584)
- expose the web UI's reversible Node changes to the Desktop bridge (#582)
- run the web app per worktree with pnpm dev:web (#589)
- expose the web UI's confirmed Node changes to the Desktop bridge behind the native sheet (#586)
- map which operations the web app places and keep one UI for every client (#592)
- install the Node as a per-user background service (MAC-SVC) (#595)
- detect goal drift on a recorded replay set under rules version 2 (DRIFT) (#588)
- name host headroom and its resource on a saturated refusal (HOST-KIND) (#587)
- create a Workspace from the Desktop web UI behind the native sheet, which names it (DW2) (#599)
- connect and sign in through the read gate, recheck and the remembered sign-in (#593)
- name the shell's profile on failed and unavailable lifecycle states (#603)
- report which Node service steps the installed Node supports with shell_capabilities (D-395) (#602)
- export the agent instruction byte limit (#609)
- signal a change for every list a client shows (OBS-1) (#612)
- keep the profile on shell lifecycle records and read the shell's capabilities (#613)
- add the web app's screen components, not yet routed (#598)
- name the limit a placement read refuses on (PLACEMENT-LIMIT) (#618)
- route the screens and wire them to the Node's data (#605)
- carry a pull request's address from the code host (PR-WEBURL) (#627)
- let the Desktop renderer read and change a Session's goal (#632)
- update and move a routine in place (ROUTINE-EDIT) (#635)
- scan staged changes and pull requests for secrets with a pinned scanner (#641)
- read the shell's update status and report a busy page (ZU3-s1) (#648)
- read the Session revision when none is named (UXF-1a) (#644)
- start the Node on bare maia-node (UXF-5) (#651)
- serve the web app as a static export a desktop shell loads, through the host seam (DW5) (#629)
- report what an update of a Node waits for (UPDATE-STATUS, D-410) (#655)
- host the web app's static export as the renderer (D-412) (#693)
- stamp a quick pass so the push that follows skips repeating it (DX-LOCAL-3) (#678)
- set a host up from a file with maia setup --config (HLS-2) (#658)
- adopt a worktree another tool made (DX-LOCAL-1) (#677)
- default --release to the installed release of the version the Node runs (UXF-4) (#656)
- strip the dependencies of a landed worktree another tool made (DX-LOCAL-2) (#675)
- judge PR CI time on job work, not runner wait (DX-4.1, D-446) (#710)
- read the revision when none is named on eleven more changes (UXF-1b) (#660)
- describe a set-up in one maia.migration/v1 file and preview its import (MIG-1a, MIG-1b) (#654)
- attach a native session in place and detach it (COE-1a) (#659)
- gate the public flip on real checks with pnpm public:check (PUB-1) (#725)
- run maia-agent as a registered executor over official Pi RPC (H5 slice 1) (#722)
- run pi as a registered executor over official Pi RPC (H5 slice 2) (#738)
- say why an executor cannot run, one Pi path (H5) (#747)
- defer public-only settings with --pre-flip before the flip (PUB-1) (#751)
- read and watch pull requests through the host's gh, no GitHub App (D-461) (#750)

### Changed

- run the scope and growth jobs on the self-hosted pool (#299)
- isolate remote install job tests from update pause flags (#302)
- keep tests off the live host load and memory (#303)
- skip the macOS job while hosted runners are blocked, and bound two slow test children (#305)
- name the build command that also builds the client's dependencies (#308)
- run the Linux build, test and release jobs on the Linux pool (#306)
- bring the roadmap back into the repository, refreshed and ready to develop (D-227) (#311)
- give every slice row a testable definition of done (Goal v2) (#316)
- add the Goal v2 definition-of-done ledger (#318)
- scope the gate to the tooling for scripts no package reaches (DX-IMPROVE) (#320)
- fail when a stated count or roadmap link drifts from the code (DOC) (#319)
- check the lean-dev defaults in check:static (DX-LEAN) (#322)
- tick Phase 0 and record the Phase 0 exit DX report (#324)
- tick DX-1, record the Phase 0 DX-4 result and mark H1a on main (#329)
- tick N1 and H1b (#333)
- define executor ids once and refuse permission modes an adapter does not enforce (H2, slice 1) (#334)
- tick N2 and GEN (#336)
- add the CFG-1 settings and CLI-1 command surface milestones (#337)
- plan DOCS-1 public docs, AX-1 benchmarks and BRD-1 work board (#338)
- name the executor ids from one leaf scope (H2, slice 2) (#339)
- plan IMG-1 Node image, REC-1 restore and SLEEP-1 idle wake (#340)
- add the first public pages and the docs contract check (DOCS-1a) (#341)
- plan PRV-1 additional agent CLI executors (#342)
- plan GOAL-1 in-place goal update (#344)
- name every executor by the protocol ids (H2, slices 3 to 5) (#343)
- move the contributor pages into the docs layout and check repository links (DOCS-1b) (#345)
- tick H2, DOCS-1a, DOCS-1b and CFG-1a (#348)
- name the exact check and surfaces for every slice row (#364)
- run every CI and Publish job on self-hosted runners (#365)
- add provider accounts and agent CLI lifecycle (PVL-1, D-264) (#371)
- compare the rewritten snapshot with the file it replaced (#382)
- add the gateway account, native steer and the compressed dogfood plan (D-280 to D-283) (#392)
- record D-278 and the APP-2 track, local web panel first (APP-2.0, APP-2.1) (#388)
- tick AP-0 and AP-1 and mark AP-2 and AP-4 in progress (#397)
- widen the board rows into a full maia board CLI family and add BRD-1n (#405)
- tick N3, N5 and ZU1d with the verifier rerun on 7a921fc8 (#399)
- add A2b, BRD-1h and BRD-1o, PRJ-1, MEM-A and decision D-287 (#407)
- tick S1-SAFE with the verifier rerun on 4cf409a9 (#408)
- tick S6n row B6 with the merge of PR #401 (#409)
- make MEM-A4 three injection paths for both engines and amend D-287 (#410)
- tick row C (GOAL-1a, GOAL-1b minimal) on df12ffca (#412)
- tick the updater every 15 minutes and record the fleet ring rollout (D-288) (#413)
- show a memory refusal naming its setting (MEM) (#418)
- write to npm through trusted publishing on a hosted runner (D-276) (#391)
- map every guardrail to the CI job that runs it (D-289) (#425)
- skip the test jobs on main for a tree a pull request run already passed (#421)
- run the Metrics comparison on pull requests and merge groups (D-289) (#427)
- prove the panel served by the Node, with paste sign-in and sign-out (APP-2.3x, APP-2.3y) (#400)
- tick APR-1 to APR-5 with the merge of #406 (bfd3170f9) (#436)
- give the drain and live update fixtures the helper unit fields (#441)
- prove the memory guard's thresholds, wiring and fleet kind (MEM) (#446)
- run the tooling and package tests on the small runner lane (#433)
- tick P1-6 H6-CLI and P1-8 MEM with the verifier rerun (#452)
- refuse a fork at another Session's turn and bind the revision and checkpoint in the confirmation (S7) (#453)
- publish to npm from the self-hosted pool with a scoped token (#464)
- serve the local panel to another machine of a private network (#469)
- prove a routine fires and shows within 60 s on a real Node (APP-2.3) (#470)
- pin the registry scan file bound at 8000 (#459)
- replace the waiting run of main and run documentation-only checks on the small lane (#462)
- skip the test jobs on main when earlier runs vouch for every commit since the green base (D-289) (#463)
- run the Node package tests in three shards (#476)
- read each file's module specifiers once across the dependency graph, package ownership and reachable files (#483)
- tick DE-1 to DE-6 with the merge of #447 (4b56e8fb0) (#467)
- run the four jobs before a publish on the small runner lane (#484)
- describe the merge queue as the way a pull request reaches main (#489)
- tick five Phase 1 rows and mark 14 merged slices On main (#492)
- pin the Phase 1 guards found by the verifier reruns (#481)
- qualify the CLI leaves the bot recipe, quick start and cutover use (B7) (#491)
- the merge queue builds the first groups in line at once (#500)
- report the member's hangup from its main loop in the signal-members scenario (#503)
- open each test database as a copy of one migrated per file (#507)
- give the protocol package's root index its own 96 KiB limit (D-316) (#509)
- pin the trigger peer and rate window, a move create error, two ZU1e guards (#510)
- open a copy of the migrated database in 24 more test files (#515)
- prove what a Node stop and start keeps, on the real process host (ZU1a-5) (#517)
- split the test shards by measured time (#519)
- open a copy of the migrated database on a file path (#520)
- fail the Linux process host suites that cannot run, and run them for Session, approval and storage changes (#522)
- mark 15 merged fleet and update rows On main (#526)
- walk the update track end to end on a fixture release (WU3-5) (#529)
- a bot drives a Session end to end over the bot endpoint (B6) (#546)
- generate the authorization matrix from the registry and bind bot receipts and cursors to their principal (AUTH) (#559)
- refuse the resume of a failed child at the concurrency cap (CAP) (#560)
- mirror 26 Phase 1 rows from the tracking issue into the DoD ledger (#563)
- update 2 Nodes through the updater run with a live Session each and fill ship metrics 1 and 5 from the result (DX-SHIP) (#572)
- check the built help tree against the Skill commands the CLI has (#575)
- replay claude-code's harness scenarios from recorded wire, 8 of 9 (H3) (#596)
- replay all nine scenarios on both vendor executors (H3) (#604)
- rename the bridge test's bearer fixture so no quoted value is named secret (#610)
- retry the pnpm setup and the merge-group lookup, and give the web suite its own job (#608)
- prove a page release stops every relay and attachment and is wired to both triggers (#611)
- pin the refusal messages and the non-retryable preflight case (#617)
- wait for a check's launcher to be ready before stopping it (#619)
- name two fixtures so a quoted value does not follow the word secret (#622)
- set each row's state to what main holds (#621)
- add the replacement readiness checklist as goal rows (#631)
- set five stale rows to what main holds (#634)
- plan updates without a restart in three tiers (ZU3) (#638)
- name the benchmark reference and the design file generically (#636)
- add .mailmap, a code of conduct, issue and pull request templates and package metadata (#637)
- add the UXF and HLS sections (least effort, headless) (#642)
- land the web app's end-to-end suite and apply the busy-Node retry rule (slice 6 of 6) (#628)
- use neutral sample names in web-lane tests and the client README (#639)
- license the repository under MIT (#646)
- plan coexistence with another session manager (COE-1) (#650)
- measure the headless setup surface and state every help node's status (HLS-0, HLS-1) (#645)
- add a quick start page that ends in a running Session (UXF-2) (#643)
- add llms.txt and make the repository easy for people and AI tools to find their way (#653)
- put the secret scan in the CI result gate and harden the fork paths (SEC-4) (#676)
- move @vllnt/eslint-config to 2.2.0 and @vllnt/typescript to 3.0.1 (#682)
- run the tooling alone for a repository file no package task reads (DX-CI-1) (#674)
- raise the size ceilings and help budgets once for the queued PRs (D-441) (#709)
- cover workspace repository attach, every exit-code set and four leaves, and fix two weak tests (COV-CLI) (#711)
- isolate the e2e viewports on the shared Node and count reads instead of timing them (#715)
- close the coverage gaps of the Node audit and drop wall-time assertions (COV-NODE) (#720)
- run the gate's tooling tests at concurrency 4 under the host lock at low load (ITER-2) (#721)
- keep the benchmark harnesses generic (BENCH-6) (#724)
- make the Metrics job the one CLI size gate (DX-6) (#723)
- give an edit's run a group of its own so it never cancels a required check on the same commit (CICD-3) (#729)
- drop e2e runs that cannot fail or repeat another width (#733)
- cover answering a Session's question, a steer whose turn ended, and the 30 s write deadline (#731)
- settle the #715 review follow-ups in the e2e suite (#734)
- run the Node package tests in four shards on the 2-vCPU lane (CICD-2) (#726)
- add the support, architecture and dependency-update files a public repository needs (#739)
- pick every job's runner by visibility and clean the tree for the public check (PUB-1) (#740)
- prove the test Node reads its settings, and give it its own Maia home (CICD-2b) (#745)

### Fixed

- keep metric snapshots and spans off stderr (#309)
- drop vulnerable zod, node-forge and glob by moving to Expo 57.0.32, and patch Desktop crates (#310)
- match a genericity term as a whole word (GEN) (#327)
- run the jobs after the build when the macOS host job is skipped (#366)
- kill the hang fixtures of the harness probe test and fail on a survivor (#420)
- bundle the config reader so Node-backed commands run from a managed install (D-290) (#432)
- publish the newest green commit that main holds, not only the tip (#429)
- show a Node without routine.runs as not offering it, not as offline (APP-R) (#443)
- disable Send while Retry is offered, and the APP-S review follow-ups (#449)
- name the Node, show Not found, and keep the Node's code (APP-2 core follow-ups) (#451)
- remove every token copy after the publish job and accept only a registry token line (#466)
- end only the Terminal whose helper is lost (#473)
- number an adopted Terminal's output above earlier cursors (#477)
- format and lint a push's own files, not the files a merge of main brought in (#475)
- read the job results from a here-string, so a failed job always fails the CI result (#479)
- refuse at preview a routine whose bare executor the Node cannot launch (#487)
- read an acceptance trailer the merge queue wrapped onto several lines (#496)
- refuse a manual rollback the previous release could not open (ZU1c-2) (#499)
- hold an adopted Terminal's program back instead of ending it (ZU1a-3e) (#506)
- read the shard weights from a coloured log, and refresh them (#524)
- close the security review findings on the updater's web step (WU3-4) (#531)
- route native steer and bot commands through the declared-command guard (X2a) (#544)
- count a parent's children on other Nodes plus the destination's own at spawn (CAP) (#545)
- read the cross-Node spawn claim fresh at confirm (CAP) (#547)
- a bot reads its own receipts alone, with an authorization matrix across CLI and MCP (AUTH) (#549)
- count a resumed child against the concurrency cap at the one place it becomes live (CAP) (#550)
- derive coordinator, turn-text and secret-transport refusals from the registry (SEC-FIX1) (#552)
- keep a fire running through its resumed turn and mask the precheck's Git directory after the bind (A6) (#554)
- put every child-creation path through the spawn caps (CAP) (#555)
- fit every Session role's operations in its own context and stop a worker MCP that cannot read it (ORCH-CTX) (#557)
- restart a busy Node at minute 30 on the shipped timer and say an update cut it (ZU1b-3) (#565)
- count a CI rerun as flaky only when a job failed before it (#567)
- run a bot's approved Session command once, under its receipt (X2a) (#573)
- close the D-SPAWN proof gaps on two started Nodes (D-SPAWN) (#571)
- hold a person's pause under a turn budget and close the goal-drift payloads (D-376) (#577)
- stop every child that has not ended and gate every resume in one SDK path (D-SPAWN) (#579)
- read the Node descriptor-path override only in tests and development builds (#583)
- make two bridge refusals definite and keep refused cancels from fencing the bridge (#585)
- bound the shell relay and keep a refused subscription from cancelling another (DW1c) (#590)
- give a read's probe its own permit bound and let requests wait their turn (READS-429) (#576)
- measure the growth budget per landed commit on a push to main (#591)
- keep a Session's output while its Node is updated (DX-SHIP) (#597)
- fail the canary command and the report check on a dropped Session (DX-SHIP) (#594)
- free a page's observations and attachments when the next page loads (#601)
- read the Node's connection-limit refusal as saturated (#606)
- quote the sheet's Name line and name every request the sheet gates (#607)
- stop the whole subtree and make the D-SPAWN check stable (D-SPAWN) (#600)
- read a remote Node's connection-limit refusal as saturated (#615)
- stop a service check whose launcher left its group (R1) (#614)
- require the Node's exact refusal marks before reading it as definite (#616)
- commit the canary record and run the packed canary update daily (DX-SHIP) (#620)
- keep asking a Node's Sessions after one refuses a stop, and reconcile from the Nodes (D-SPAWN) (#624)
- refuse a parent claim on session.resume from the page (#626)
- sign a webhook only with a variable meant for it (WEBHOOK-SECRETENV) (#625)
- keep a Node's Sessions through a rolled-back update (DX-SHIP) (#623)
- accept a node saturation kind on a saturated refusal (D-409) (#630)
- name the blockers of a refused host and let the canary job turn lingering on (CANARY-RUN) (#633)
- hold free disk to the lower of a percentage and a size (DISK-FLOOR) (#640)
- free the Node's slots when a browser leaves the front, retry a sign-in held at admission, and make the Session list a list of links (#649)
- fail the headless surface check when the tree loses a measured leaf (HLS-0) (#657)
- say why a local discovery failed and the one command to type (UXF-3) (#647)
- load only the extensions a person names (SEC-2) (#661)
- read the updater state from a file its owner alone can write (SEC-18) (#680)
- bound remote request writes and observation opens by deadline (#695)
- free the Node's slots in the browser suite, fix the tablet layout and two flaky tests (#698)
- make the development front's key in Node, so every openssl signs a P-256 certificate (#699)
- limit host consent to one Session and read containment from the Node (SEC-5) (#702)
- trust only the app's origins, and tighten the bridge deadline tests (#703)
- give the Node changes' instance read a deadline, so a restored page subscribes again (#700)
- end a discovery read of a silent harness at a deadline (DISC-DEADLINE) (#673)
- remove the credential file only when this run created it (SEC-12) (#679)
- report an unconfirmed sign-out and sign out the other tabs (SEC-17) (#705)
- cancel the session check's request and keep a sign-out going when its after-clear step dies (#708)
- name the restart for a Node that refuses the status check, and read a failed discovery through one SDK accessor (UXF-3) (#697)
- publish the canary through npm trusted publishing again (CANARY-OIDC) (#696)
- read prompt files and AGENTS.md without following links (SEC-7) (#707)
- say the Node is offline when it stops answering, and keep the page's data (#727)
- interrupt a running turn at the Session's revision, the one turn.interrupt takes (#730)
- drop a held read the Node refuses, and pass retried through every followed read (#732)
- keep one telemetry batch in flight per signal so a slow trace file drops no startup span (OBS-SHUT-1) (#736)
- keep a cut Session line whole in its tooltip (#737)
- make the counts of what waits readable in the light theme (#735)
- pin patched decode-uri-component, minimatch and glob (#746)
- close the SEC-18 follow-ups in the updater state file (SEC-18b) (#748)

[Unreleased]: https://github.com/vllnt/maia/compare/v0.1.0-canary.704...HEAD
[0.1.0-canary.704]: https://github.com/vllnt/maia/compare/v0.1.0-canary.703...v0.1.0-canary.704
[0.1.0-canary.703]: https://github.com/vllnt/maia/compare/v0.1.0-canary.702...v0.1.0-canary.703
[0.1.0-canary.702]: https://github.com/vllnt/maia/compare/v0.1.0-canary.701...v0.1.0-canary.702
[0.1.0-canary.701]: https://github.com/vllnt/maia/compare/v0.1.0-canary.700...v0.1.0-canary.701
[0.1.0-canary.700]: https://github.com/vllnt/maia/compare/v0.1.0-canary.699...v0.1.0-canary.700
[0.1.0-canary.699]: https://github.com/vllnt/maia/compare/v0.1.0-canary.698...v0.1.0-canary.699
[0.1.0-canary.698]: https://github.com/vllnt/maia/compare/v0.1.0-canary.697...v0.1.0-canary.698
[0.1.0-canary.697]: https://github.com/vllnt/maia/compare/v0.1.0-canary.696...v0.1.0-canary.697
[0.1.0-canary.696]: https://github.com/vllnt/maia/compare/v0.1.0-canary.695...v0.1.0-canary.696
[0.1.0-canary.695]: https://github.com/vllnt/maia/compare/v0.1.0-canary.694...v0.1.0-canary.695
[0.1.0-canary.694]: https://github.com/vllnt/maia/compare/v0.1.0-canary.693...v0.1.0-canary.694
[0.1.0-canary.693]: https://github.com/vllnt/maia/compare/v0.1.0-canary.692...v0.1.0-canary.693
[0.1.0-canary.692]: https://github.com/vllnt/maia/compare/v0.1.0-canary.691...v0.1.0-canary.692
[0.1.0-canary.691]: https://github.com/vllnt/maia/compare/v0.1.0-canary.690...v0.1.0-canary.691
[0.1.0-canary.690]: https://github.com/vllnt/maia/compare/v0.1.0-canary.689...v0.1.0-canary.690
[0.1.0-canary.689]: https://github.com/vllnt/maia/compare/v0.1.0-canary.688...v0.1.0-canary.689
[0.1.0-canary.688]: https://github.com/vllnt/maia/compare/v0.1.0-canary.687...v0.1.0-canary.688
[0.1.0-canary.687]: https://github.com/vllnt/maia/compare/v0.1.0-canary.686...v0.1.0-canary.687
[0.1.0-canary.686]: https://github.com/vllnt/maia/compare/v0.1.0-canary.685...v0.1.0-canary.686
[0.1.0-canary.685]: https://github.com/vllnt/maia/compare/v0.1.0-canary.684...v0.1.0-canary.685
[0.1.0-canary.684]: https://github.com/vllnt/maia/compare/v0.1.0-canary.683...v0.1.0-canary.684
[0.1.0-canary.683]: https://github.com/vllnt/maia/compare/v0.1.0-canary.682...v0.1.0-canary.683
[0.1.0-canary.682]: https://github.com/vllnt/maia/compare/v0.1.0-canary.681...v0.1.0-canary.682
[0.1.0-canary.681]: https://github.com/vllnt/maia/compare/v0.1.0-canary.680...v0.1.0-canary.681
[0.1.0-canary.680]: https://github.com/vllnt/maia/compare/v0.1.0-canary.679...v0.1.0-canary.680
[0.1.0-canary.679]: https://github.com/vllnt/maia/compare/v0.1.0-canary.678...v0.1.0-canary.679
[0.1.0-canary.678]: https://github.com/vllnt/maia/compare/v0.1.0-canary.677...v0.1.0-canary.678
[0.1.0-canary.677]: https://github.com/vllnt/maia/compare/v0.1.0-canary.676...v0.1.0-canary.677
[0.1.0-canary.676]: https://github.com/vllnt/maia/compare/v0.1.0-canary.675...v0.1.0-canary.676
[0.1.0-canary.675]: https://github.com/vllnt/maia/compare/v0.1.0-canary.674...v0.1.0-canary.675
[0.1.0-canary.674]: https://github.com/vllnt/maia/compare/v0.1.0-canary.673...v0.1.0-canary.674
[0.1.0-canary.673]: https://github.com/vllnt/maia/compare/v0.1.0-canary.672...v0.1.0-canary.673
[0.1.0-canary.672]: https://github.com/vllnt/maia/compare/v0.1.0-canary.671...v0.1.0-canary.672
[0.1.0-canary.671]: https://github.com/vllnt/maia/compare/v0.1.0-canary.670...v0.1.0-canary.671
[0.1.0-canary.670]: https://github.com/vllnt/maia/compare/v0.1.0-canary.669...v0.1.0-canary.670
[0.1.0-canary.669]: https://github.com/vllnt/maia/compare/v0.1.0-canary.668...v0.1.0-canary.669
[0.1.0-canary.668]: https://github.com/vllnt/maia/compare/v0.1.0-canary.667...v0.1.0-canary.668
[0.1.0-canary.667]: https://github.com/vllnt/maia/compare/v0.1.0-canary.666...v0.1.0-canary.667
[0.1.0-canary.666]: https://github.com/vllnt/maia/compare/v0.1.0-canary.665...v0.1.0-canary.666
[0.1.0-canary.665]: https://github.com/vllnt/maia/compare/v0.1.0-canary.664...v0.1.0-canary.665
[0.1.0-canary.664]: https://github.com/vllnt/maia/compare/v0.1.0-canary.663...v0.1.0-canary.664
[0.1.0-canary.663]: https://github.com/vllnt/maia/compare/v0.1.0-canary.662...v0.1.0-canary.663
[0.1.0-canary.662]: https://github.com/vllnt/maia/compare/v0.1.0-canary.661...v0.1.0-canary.662
[0.1.0-canary.661]: https://github.com/vllnt/maia/compare/v0.1.0-canary.660...v0.1.0-canary.661
[0.1.0-canary.660]: https://github.com/vllnt/maia/compare/v0.1.0-canary.659...v0.1.0-canary.660
[0.1.0-canary.659]: https://github.com/vllnt/maia/compare/v0.1.0-canary.658...v0.1.0-canary.659
[0.1.0-canary.658]: https://github.com/vllnt/maia/compare/v0.1.0-canary.657...v0.1.0-canary.658
[0.1.0-canary.657]: https://github.com/vllnt/maia/compare/v0.1.0-canary.656...v0.1.0-canary.657
[0.1.0-canary.656]: https://github.com/vllnt/maia/compare/v0.1.0-canary.655...v0.1.0-canary.656
[0.1.0-canary.655]: https://github.com/vllnt/maia/compare/v0.1.0-canary.654...v0.1.0-canary.655
[0.1.0-canary.654]: https://github.com/vllnt/maia/compare/v0.1.0-canary.653...v0.1.0-canary.654
[0.1.0-canary.653]: https://github.com/vllnt/maia/compare/v0.1.0-canary.652...v0.1.0-canary.653
[0.1.0-canary.652]: https://github.com/vllnt/maia/compare/v0.1.0-canary.651...v0.1.0-canary.652
[0.1.0-canary.651]: https://github.com/vllnt/maia/compare/v0.1.0-canary.650...v0.1.0-canary.651
[0.1.0-canary.650]: https://github.com/vllnt/maia/compare/v0.1.0-canary.649...v0.1.0-canary.650
[0.1.0-canary.649]: https://github.com/vllnt/maia/compare/v0.1.0-canary.648...v0.1.0-canary.649
[0.1.0-canary.648]: https://github.com/vllnt/maia/compare/v0.1.0-canary.647...v0.1.0-canary.648
[0.1.0-canary.647]: https://github.com/vllnt/maia/compare/v0.1.0-canary.646...v0.1.0-canary.647
[0.1.0-canary.646]: https://github.com/vllnt/maia/compare/v0.1.0-canary.645...v0.1.0-canary.646
[0.1.0-canary.645]: https://github.com/vllnt/maia/compare/v0.1.0-canary.644...v0.1.0-canary.645
[0.1.0-canary.644]: https://github.com/vllnt/maia/compare/v0.1.0-canary.643...v0.1.0-canary.644
[0.1.0-canary.643]: https://github.com/vllnt/maia/compare/v0.1.0-canary.642...v0.1.0-canary.643
[0.1.0-canary.642]: https://github.com/vllnt/maia/compare/v0.1.0-canary.641...v0.1.0-canary.642
[0.1.0-canary.641]: https://github.com/vllnt/maia/compare/v0.1.0-canary.640...v0.1.0-canary.641
[0.1.0-canary.640]: https://github.com/vllnt/maia/compare/v0.1.0-canary.639...v0.1.0-canary.640
[0.1.0-canary.639]: https://github.com/vllnt/maia/compare/v0.1.0-canary.638...v0.1.0-canary.639
[0.1.0-canary.638]: https://github.com/vllnt/maia/compare/v0.1.0-canary.637...v0.1.0-canary.638
[0.1.0-canary.637]: https://github.com/vllnt/maia/compare/v0.1.0-canary.636...v0.1.0-canary.637
[0.1.0-canary.636]: https://github.com/vllnt/maia/compare/v0.1.0-canary.635...v0.1.0-canary.636
[0.1.0-canary.635]: https://github.com/vllnt/maia/compare/v0.1.0-canary.634...v0.1.0-canary.635
[0.1.0-canary.634]: https://github.com/vllnt/maia/compare/v0.1.0-canary.633...v0.1.0-canary.634
[0.1.0-canary.633]: https://github.com/vllnt/maia/compare/v0.1.0-canary.632...v0.1.0-canary.633
[0.1.0-canary.632]: https://github.com/vllnt/maia/compare/v0.1.0-canary.631...v0.1.0-canary.632
[0.1.0-canary.631]: https://github.com/vllnt/maia/compare/v0.1.0-canary.630...v0.1.0-canary.631
[0.1.0-canary.630]: https://github.com/vllnt/maia/compare/v0.1.0-canary.629...v0.1.0-canary.630
[0.1.0-canary.629]: https://github.com/vllnt/maia/compare/v0.1.0-canary.628...v0.1.0-canary.629
[0.1.0-canary.628]: https://github.com/vllnt/maia/compare/v0.1.0-canary.627...v0.1.0-canary.628
[0.1.0-canary.627]: https://github.com/vllnt/maia/compare/v0.1.0-canary.626...v0.1.0-canary.627
[0.1.0-canary.626]: https://github.com/vllnt/maia/compare/v0.1.0-canary.625...v0.1.0-canary.626
[0.1.0-canary.625]: https://github.com/vllnt/maia/compare/v0.1.0-canary.624...v0.1.0-canary.625
[0.1.0-canary.624]: https://github.com/vllnt/maia/compare/v0.1.0-canary.623...v0.1.0-canary.624
[0.1.0-canary.623]: https://github.com/vllnt/maia/compare/v0.1.0-canary.622...v0.1.0-canary.623
[0.1.0-canary.622]: https://github.com/vllnt/maia/compare/v0.1.0-canary.621...v0.1.0-canary.622
[0.1.0-canary.621]: https://github.com/vllnt/maia/compare/v0.1.0-canary.620...v0.1.0-canary.621
[0.1.0-canary.620]: https://github.com/vllnt/maia/compare/v0.1.0-canary.619...v0.1.0-canary.620
[0.1.0-canary.619]: https://github.com/vllnt/maia/compare/v0.1.0-canary.618...v0.1.0-canary.619
[0.1.0-canary.618]: https://github.com/vllnt/maia/compare/v0.1.0-canary.617...v0.1.0-canary.618
[0.1.0-canary.617]: https://github.com/vllnt/maia/compare/v0.1.0-canary.616...v0.1.0-canary.617
[0.1.0-canary.616]: https://github.com/vllnt/maia/compare/v0.1.0-canary.615...v0.1.0-canary.616
[0.1.0-canary.615]: https://github.com/vllnt/maia/compare/v0.1.0-canary.614...v0.1.0-canary.615
[0.1.0-canary.614]: https://github.com/vllnt/maia/compare/v0.1.0-canary.612...v0.1.0-canary.614
[0.1.0-canary.612]: https://github.com/vllnt/maia/compare/v0.1.0-canary.611...v0.1.0-canary.612
[0.1.0-canary.611]: https://github.com/vllnt/maia/compare/v0.1.0-canary.610...v0.1.0-canary.611
[0.1.0-canary.610]: https://github.com/vllnt/maia/compare/v0.1.0-canary.609...v0.1.0-canary.610
[0.1.0-canary.609]: https://github.com/vllnt/maia/compare/v0.1.0-canary.608...v0.1.0-canary.609
[0.1.0-canary.608]: https://github.com/vllnt/maia/compare/v0.1.0-canary.607...v0.1.0-canary.608
[0.1.0-canary.607]: https://github.com/vllnt/maia/compare/v0.1.0-canary.606...v0.1.0-canary.607
[0.1.0-canary.606]: https://github.com/vllnt/maia/compare/v0.1.0-canary.605...v0.1.0-canary.606
[0.1.0-canary.605]: https://github.com/vllnt/maia/compare/v0.1.0-canary.604...v0.1.0-canary.605
[0.1.0-canary.604]: https://github.com/vllnt/maia/compare/v0.1.0-canary.603...v0.1.0-canary.604
[0.1.0-canary.603]: https://github.com/vllnt/maia/compare/v0.1.0-canary.602...v0.1.0-canary.603
[0.1.0-canary.602]: https://github.com/vllnt/maia/compare/v0.1.0-canary.601...v0.1.0-canary.602
[0.1.0-canary.601]: https://github.com/vllnt/maia/compare/v0.1.0-canary.600...v0.1.0-canary.601
[0.1.0-canary.600]: https://github.com/vllnt/maia/compare/v0.1.0-canary.599...v0.1.0-canary.600
[0.1.0-canary.599]: https://github.com/vllnt/maia/compare/v0.1.0-canary.598...v0.1.0-canary.599
[0.1.0-canary.598]: https://github.com/vllnt/maia/compare/v0.1.0-canary.597...v0.1.0-canary.598
[0.1.0-canary.597]: https://github.com/vllnt/maia/compare/v0.1.0-canary.596...v0.1.0-canary.597
[0.1.0-canary.596]: https://github.com/vllnt/maia/compare/v0.1.0-canary.595...v0.1.0-canary.596
[0.1.0-canary.595]: https://github.com/vllnt/maia/compare/v0.1.0-canary.594...v0.1.0-canary.595
[0.1.0-canary.594]: https://github.com/vllnt/maia/compare/v0.1.0-canary.593...v0.1.0-canary.594
[0.1.0-canary.593]: https://github.com/vllnt/maia/compare/v0.1.0-canary.592...v0.1.0-canary.593
[0.1.0-canary.592]: https://github.com/vllnt/maia/compare/v0.1.0-canary.591...v0.1.0-canary.592
[0.1.0-canary.591]: https://github.com/vllnt/maia/compare/v0.1.0-canary.590...v0.1.0-canary.591
[0.1.0-canary.590]: https://github.com/vllnt/maia/compare/v0.1.0-canary.589...v0.1.0-canary.590
[0.1.0-canary.589]: https://github.com/vllnt/maia/compare/v0.1.0-canary.588...v0.1.0-canary.589
[0.1.0-canary.588]: https://github.com/vllnt/maia/compare/v0.1.0-canary.587...v0.1.0-canary.588
[0.1.0-canary.587]: https://github.com/vllnt/maia/compare/v0.1.0-canary.586...v0.1.0-canary.587
[0.1.0-canary.586]: https://github.com/vllnt/maia/compare/v0.1.0-canary.585...v0.1.0-canary.586
[0.1.0-canary.585]: https://github.com/vllnt/maia/compare/v0.1.0-canary.584...v0.1.0-canary.585
[0.1.0-canary.584]: https://github.com/vllnt/maia/compare/v0.1.0-canary.583...v0.1.0-canary.584
[0.1.0-canary.583]: https://github.com/vllnt/maia/compare/v0.1.0-canary.582...v0.1.0-canary.583
[0.1.0-canary.582]: https://github.com/vllnt/maia/compare/v0.1.0-canary.581...v0.1.0-canary.582
[0.1.0-canary.581]: https://github.com/vllnt/maia/compare/v0.1.0-canary.580...v0.1.0-canary.581
[0.1.0-canary.580]: https://github.com/vllnt/maia/compare/v0.1.0-canary.579...v0.1.0-canary.580
[0.1.0-canary.579]: https://github.com/vllnt/maia/compare/v0.1.0-canary.578...v0.1.0-canary.579
[0.1.0-canary.578]: https://github.com/vllnt/maia/compare/v0.1.0-canary.577...v0.1.0-canary.578
[0.1.0-canary.577]: https://github.com/vllnt/maia/compare/v0.1.0-canary.576...v0.1.0-canary.577
[0.1.0-canary.576]: https://github.com/vllnt/maia/compare/v0.1.0-canary.574...v0.1.0-canary.576
[0.1.0-canary.574]: https://github.com/vllnt/maia/compare/v0.1.0-canary.573...v0.1.0-canary.574
[0.1.0-canary.573]: https://github.com/vllnt/maia/compare/v0.1.0-canary.572...v0.1.0-canary.573
[0.1.0-canary.572]: https://github.com/vllnt/maia/compare/v0.1.0-canary.571...v0.1.0-canary.572
[0.1.0-canary.571]: https://github.com/vllnt/maia/compare/v0.1.0-canary.570...v0.1.0-canary.571
[0.1.0-canary.570]: https://github.com/vllnt/maia/compare/v0.1.0-canary.569...v0.1.0-canary.570
[0.1.0-canary.569]: https://github.com/vllnt/maia/compare/v0.1.0-canary.568...v0.1.0-canary.569
[0.1.0-canary.568]: https://github.com/vllnt/maia/compare/v0.1.0-canary.567...v0.1.0-canary.568
[0.1.0-canary.567]: https://github.com/vllnt/maia/compare/v0.1.0-canary.566...v0.1.0-canary.567
[0.1.0-canary.566]: https://github.com/vllnt/maia/compare/v0.1.0-canary.565...v0.1.0-canary.566
[0.1.0-canary.565]: https://github.com/vllnt/maia/compare/v0.1.0-canary.564...v0.1.0-canary.565
[0.1.0-canary.564]: https://github.com/vllnt/maia/compare/v0.1.0-canary.563...v0.1.0-canary.564
[0.1.0-canary.563]: https://github.com/vllnt/maia/compare/v0.1.0-canary.562...v0.1.0-canary.563
[0.1.0-canary.562]: https://github.com/vllnt/maia/compare/v0.1.0-canary.561...v0.1.0-canary.562
[0.1.0-canary.561]: https://github.com/vllnt/maia/compare/v0.1.0-canary.560...v0.1.0-canary.561
[0.1.0-canary.560]: https://github.com/vllnt/maia/compare/v0.1.0-canary.559...v0.1.0-canary.560
[0.1.0-canary.559]: https://github.com/vllnt/maia/compare/v0.1.0-canary.558...v0.1.0-canary.559
[0.1.0-canary.558]: https://github.com/vllnt/maia/compare/v0.1.0-canary.557...v0.1.0-canary.558
[0.1.0-canary.557]: https://github.com/vllnt/maia/compare/v0.1.0-canary.556...v0.1.0-canary.557
[0.1.0-canary.556]: https://github.com/vllnt/maia/compare/v0.1.0-canary.555...v0.1.0-canary.556
[0.1.0-canary.555]: https://github.com/vllnt/maia/compare/v0.1.0-canary.554...v0.1.0-canary.555
[0.1.0-canary.554]: https://github.com/vllnt/maia/compare/v0.1.0-canary.553...v0.1.0-canary.554
[0.1.0-canary.553]: https://github.com/vllnt/maia/compare/v0.1.0-canary.552...v0.1.0-canary.553
[0.1.0-canary.552]: https://github.com/vllnt/maia/compare/v0.1.0-canary.551...v0.1.0-canary.552
[0.1.0-canary.551]: https://github.com/vllnt/maia/compare/v0.1.0-canary.550...v0.1.0-canary.551
[0.1.0-canary.550]: https://github.com/vllnt/maia/compare/v0.1.0-canary.549...v0.1.0-canary.550
[0.1.0-canary.549]: https://github.com/vllnt/maia/compare/v0.1.0-canary.548...v0.1.0-canary.549
[0.1.0-canary.548]: https://github.com/vllnt/maia/compare/v0.1.0-canary.547...v0.1.0-canary.548
[0.1.0-canary.547]: https://github.com/vllnt/maia/compare/v0.1.0-canary.546...v0.1.0-canary.547
[0.1.0-canary.546]: https://github.com/vllnt/maia/compare/v0.1.0-canary.545...v0.1.0-canary.546
[0.1.0-canary.545]: https://github.com/vllnt/maia/compare/v0.1.0-canary.544...v0.1.0-canary.545
[0.1.0-canary.544]: https://github.com/vllnt/maia/compare/v0.1.0-canary.543...v0.1.0-canary.544
[0.1.0-canary.543]: https://github.com/vllnt/maia/compare/v0.1.0-canary.542...v0.1.0-canary.543
[0.1.0-canary.542]: https://github.com/vllnt/maia/compare/v0.1.0-canary.541...v0.1.0-canary.542
[0.1.0-canary.541]: https://github.com/vllnt/maia/compare/v0.1.0-canary.540...v0.1.0-canary.541
[0.1.0-canary.540]: https://github.com/vllnt/maia/compare/v0.1.0-canary.539...v0.1.0-canary.540
[0.1.0-canary.539]: https://github.com/vllnt/maia/compare/v0.1.0-canary.538...v0.1.0-canary.539
[0.1.0-canary.538]: https://github.com/vllnt/maia/compare/v0.1.0-canary.537...v0.1.0-canary.538
[0.1.0-canary.537]: https://github.com/vllnt/maia/compare/v0.1.0-canary.536...v0.1.0-canary.537
[0.1.0-canary.536]: https://github.com/vllnt/maia/compare/v0.1.0-canary.535...v0.1.0-canary.536
[0.1.0-canary.535]: https://github.com/vllnt/maia/compare/v0.1.0-canary.534...v0.1.0-canary.535
[0.1.0-canary.534]: https://github.com/vllnt/maia/compare/v0.1.0-canary.533...v0.1.0-canary.534
[0.1.0-canary.533]: https://github.com/vllnt/maia/compare/v0.1.0-canary.532...v0.1.0-canary.533
[0.1.0-canary.532]: https://github.com/vllnt/maia/compare/v0.1.0-canary.531...v0.1.0-canary.532
[0.1.0-canary.531]: https://github.com/vllnt/maia/compare/v0.1.0-canary.530...v0.1.0-canary.531
[0.1.0-canary.530]: https://github.com/vllnt/maia/compare/v0.1.0-canary.529...v0.1.0-canary.530
[0.1.0-canary.529]: https://github.com/vllnt/maia/compare/v0.1.0-canary.528...v0.1.0-canary.529
[0.1.0-canary.528]: https://github.com/vllnt/maia/compare/v0.1.0-canary.527...v0.1.0-canary.528
[0.1.0-canary.527]: https://github.com/vllnt/maia/compare/v0.1.0-canary.526...v0.1.0-canary.527
[0.1.0-canary.526]: https://github.com/vllnt/maia/compare/v0.1.0-canary.525...v0.1.0-canary.526
[0.1.0-canary.525]: https://github.com/vllnt/maia/compare/v0.1.0-canary.524...v0.1.0-canary.525
[0.1.0-canary.524]: https://github.com/vllnt/maia/compare/v0.1.0-canary.523...v0.1.0-canary.524
[0.1.0-canary.523]: https://github.com/vllnt/maia/compare/v0.1.0-canary.522...v0.1.0-canary.523
[0.1.0-canary.522]: https://github.com/vllnt/maia/compare/v0.1.0-canary.521...v0.1.0-canary.522
[0.1.0-canary.521]: https://github.com/vllnt/maia/compare/v0.1.0-canary.520...v0.1.0-canary.521
[0.1.0-canary.520]: https://github.com/vllnt/maia/compare/v0.1.0-canary.519...v0.1.0-canary.520
[0.1.0-canary.519]: https://github.com/vllnt/maia/compare/v0.1.0-canary.518...v0.1.0-canary.519
[0.1.0-canary.518]: https://github.com/vllnt/maia/compare/v0.1.0-canary.517...v0.1.0-canary.518
[0.1.0-canary.517]: https://github.com/vllnt/maia/compare/v0.1.0-canary.516...v0.1.0-canary.517
[0.1.0-canary.516]: https://github.com/vllnt/maia/compare/v0.1.0-canary.515...v0.1.0-canary.516
[0.1.0-canary.515]: https://github.com/vllnt/maia/compare/v0.1.0-canary.514...v0.1.0-canary.515
[0.1.0-canary.514]: https://github.com/vllnt/maia/compare/v0.1.0-canary.513...v0.1.0-canary.514
[0.1.0-canary.513]: https://github.com/vllnt/maia/compare/v0.1.0-canary.512...v0.1.0-canary.513
[0.1.0-canary.512]: https://github.com/vllnt/maia/compare/v0.1.0-canary.511...v0.1.0-canary.512
[0.1.0-canary.511]: https://github.com/vllnt/maia/compare/v0.1.0-canary.510...v0.1.0-canary.511
[0.1.0-canary.510]: https://github.com/vllnt/maia/compare/v0.1.0-canary.509...v0.1.0-canary.510
[0.1.0-canary.509]: https://github.com/vllnt/maia/compare/v0.1.0-canary.508...v0.1.0-canary.509
[0.1.0-canary.508]: https://github.com/vllnt/maia/compare/v0.1.0-canary.507...v0.1.0-canary.508
[0.1.0-canary.507]: https://github.com/vllnt/maia/compare/v0.1.0-canary.506...v0.1.0-canary.507
[0.1.0-canary.506]: https://github.com/vllnt/maia/compare/v0.1.0-canary.505...v0.1.0-canary.506
[0.1.0-canary.505]: https://github.com/vllnt/maia/compare/v0.1.0-canary.504...v0.1.0-canary.505
[0.1.0-canary.504]: https://github.com/vllnt/maia/compare/v0.1.0-canary.503...v0.1.0-canary.504
[0.1.0-canary.503]: https://github.com/vllnt/maia/compare/v0.1.0-canary.502...v0.1.0-canary.503
[0.1.0-canary.502]: https://github.com/vllnt/maia/compare/v0.1.0-canary.501...v0.1.0-canary.502
[0.1.0-canary.501]: https://github.com/vllnt/maia/compare/v0.1.0-canary.500...v0.1.0-canary.501
[0.1.0-canary.500]: https://github.com/vllnt/maia/compare/v0.1.0-canary.499...v0.1.0-canary.500
[0.1.0-canary.499]: https://github.com/vllnt/maia/compare/v0.1.0-canary.498...v0.1.0-canary.499
[0.1.0-canary.498]: https://github.com/vllnt/maia/compare/v0.1.0-canary.497...v0.1.0-canary.498
[0.1.0-canary.497]: https://github.com/vllnt/maia/compare/v0.1.0-canary.496...v0.1.0-canary.497
[0.1.0-canary.496]: https://github.com/vllnt/maia/compare/v0.1.0-canary.495...v0.1.0-canary.496
[0.1.0-canary.495]: https://github.com/vllnt/maia/compare/v0.1.0-canary.494...v0.1.0-canary.495
[0.1.0-canary.494]: https://github.com/vllnt/maia/compare/v0.1.0-canary.493...v0.1.0-canary.494
[0.1.0-canary.493]: https://github.com/vllnt/maia/compare/v0.1.0-canary.492...v0.1.0-canary.493
[0.1.0-canary.492]: https://github.com/vllnt/maia/compare/v0.1.0-canary.491...v0.1.0-canary.492
[0.1.0-canary.491]: https://github.com/vllnt/maia/compare/v0.1.0-canary.490...v0.1.0-canary.491
[0.1.0-canary.490]: https://github.com/vllnt/maia/compare/v0.1.0-canary.489...v0.1.0-canary.490
[0.1.0-canary.489]: https://github.com/vllnt/maia/compare/v0.1.0-canary.488...v0.1.0-canary.489
[0.1.0-canary.488]: https://github.com/vllnt/maia/compare/v0.1.0-canary.487...v0.1.0-canary.488
[0.1.0-canary.487]: https://github.com/vllnt/maia/compare/v0.1.0-canary.486...v0.1.0-canary.487
[0.1.0-canary.486]: https://github.com/vllnt/maia/compare/v0.1.0-canary.485...v0.1.0-canary.486
[0.1.0-canary.485]: https://github.com/vllnt/maia/compare/v0.1.0-canary.484...v0.1.0-canary.485
[0.1.0-canary.484]: https://github.com/vllnt/maia/compare/v0.1.0-canary.483...v0.1.0-canary.484
[0.1.0-canary.483]: https://github.com/vllnt/maia/compare/v0.1.0-canary.482...v0.1.0-canary.483
[0.1.0-canary.482]: https://github.com/vllnt/maia/compare/v0.1.0-canary.481...v0.1.0-canary.482
[0.1.0-canary.481]: https://github.com/vllnt/maia/compare/v0.1.0-canary.480...v0.1.0-canary.481
[0.1.0-canary.480]: https://github.com/vllnt/maia/compare/v0.1.0-canary.479...v0.1.0-canary.480
[0.1.0-canary.479]: https://github.com/vllnt/maia/compare/v0.1.0-canary.478...v0.1.0-canary.479
[0.1.0-canary.478]: https://github.com/vllnt/maia/compare/v0.1.0-canary.477...v0.1.0-canary.478
[0.1.0-canary.477]: https://github.com/vllnt/maia/compare/v0.1.0-canary.476...v0.1.0-canary.477
[0.1.0-canary.476]: https://github.com/vllnt/maia/compare/v0.1.0-canary.475...v0.1.0-canary.476
[0.1.0-canary.475]: https://github.com/vllnt/maia/compare/v0.1.0-canary.474...v0.1.0-canary.475
[0.1.0-canary.474]: https://github.com/vllnt/maia/compare/v0.1.0-canary.473...v0.1.0-canary.474
[0.1.0-canary.473]: https://github.com/vllnt/maia/compare/v0.1.0-canary.472...v0.1.0-canary.473
[0.1.0-canary.472]: https://github.com/vllnt/maia/compare/v0.1.0-canary.471...v0.1.0-canary.472
[0.1.0-canary.471]: https://github.com/vllnt/maia/compare/v0.1.0-canary.470...v0.1.0-canary.471
[0.1.0-canary.470]: https://github.com/vllnt/maia/compare/v0.1.0-canary.469...v0.1.0-canary.470
[0.1.0-canary.469]: https://github.com/vllnt/maia/compare/v0.1.0-canary.468...v0.1.0-canary.469
[0.1.0-canary.468]: https://github.com/vllnt/maia/compare/v0.1.0-canary.467...v0.1.0-canary.468
[0.1.0-canary.467]: https://github.com/vllnt/maia/compare/v0.1.0-canary.466...v0.1.0-canary.467
[0.1.0-canary.466]: https://github.com/vllnt/maia/compare/v0.1.0-canary.465...v0.1.0-canary.466
[0.1.0-canary.465]: https://github.com/vllnt/maia/compare/v0.1.0-canary.464...v0.1.0-canary.465
[0.1.0-canary.464]: https://github.com/vllnt/maia/compare/v0.1.0-canary.463...v0.1.0-canary.464
[0.1.0-canary.463]: https://github.com/vllnt/maia/compare/v0.1.0-canary.462...v0.1.0-canary.463
[0.1.0-canary.462]: https://github.com/vllnt/maia/compare/v0.1.0-canary.461...v0.1.0-canary.462
[0.1.0-canary.461]: https://github.com/vllnt/maia/compare/v0.1.0-canary.460...v0.1.0-canary.461
[0.1.0-canary.460]: https://github.com/vllnt/maia/compare/v0.1.0-canary.459...v0.1.0-canary.460
[0.1.0-canary.459]: https://github.com/vllnt/maia/compare/v0.1.0-canary.458...v0.1.0-canary.459
[0.1.0-canary.458]: https://github.com/vllnt/maia/compare/v0.1.0-canary.457...v0.1.0-canary.458
[0.1.0-canary.457]: https://github.com/vllnt/maia/compare/v0.1.0-canary.456...v0.1.0-canary.457
[0.1.0-canary.456]: https://github.com/vllnt/maia/compare/v0.1.0-canary.455...v0.1.0-canary.456
[0.1.0-canary.455]: https://github.com/vllnt/maia/compare/v0.1.0-canary.454...v0.1.0-canary.455
[0.1.0-canary.454]: https://github.com/vllnt/maia/compare/v0.1.0-canary.453...v0.1.0-canary.454
[0.1.0-canary.453]: https://github.com/vllnt/maia/compare/v0.1.0-canary.452...v0.1.0-canary.453
[0.1.0-canary.452]: https://github.com/vllnt/maia/compare/v0.1.0-canary.451...v0.1.0-canary.452
[0.1.0-canary.451]: https://github.com/vllnt/maia/compare/v0.1.0-canary.450...v0.1.0-canary.451
[0.1.0-canary.450]: https://github.com/vllnt/maia/compare/v0.1.0-canary.449...v0.1.0-canary.450
[0.1.0-canary.449]: https://github.com/vllnt/maia/compare/v0.1.0-canary.448...v0.1.0-canary.449
[0.1.0-canary.448]: https://github.com/vllnt/maia/compare/v0.1.0-canary.447...v0.1.0-canary.448
[0.1.0-canary.447]: https://github.com/vllnt/maia/compare/v0.1.0-canary.446...v0.1.0-canary.447
[0.1.0-canary.446]: https://github.com/vllnt/maia/compare/v0.1.0-canary.445...v0.1.0-canary.446
[0.1.0-canary.445]: https://github.com/vllnt/maia/compare/v0.1.0-canary.444...v0.1.0-canary.445
[0.1.0-canary.444]: https://github.com/vllnt/maia/compare/v0.1.0-canary.443...v0.1.0-canary.444
[0.1.0-canary.443]: https://github.com/vllnt/maia/compare/v0.1.0-canary.442...v0.1.0-canary.443
[0.1.0-canary.442]: https://github.com/vllnt/maia/compare/v0.1.0-canary.441...v0.1.0-canary.442
[0.1.0-canary.441]: https://github.com/vllnt/maia/compare/v0.1.0-canary.440...v0.1.0-canary.441
[0.1.0-canary.440]: https://github.com/vllnt/maia/compare/v0.1.0-canary.439...v0.1.0-canary.440
[0.1.0-canary.439]: https://github.com/vllnt/maia/compare/v0.1.0-canary.438...v0.1.0-canary.439
[0.1.0-canary.438]: https://github.com/vllnt/maia/compare/v0.1.0-canary.437...v0.1.0-canary.438
[0.1.0-canary.437]: https://github.com/vllnt/maia/compare/v0.1.0-canary.436...v0.1.0-canary.437
[0.1.0-canary.436]: https://github.com/vllnt/maia/compare/v0.1.0-canary.435...v0.1.0-canary.436
[0.1.0-canary.435]: https://github.com/vllnt/maia/compare/v0.1.0-canary.434...v0.1.0-canary.435
[0.1.0-canary.434]: https://github.com/vllnt/maia/compare/v0.1.0-canary.433...v0.1.0-canary.434
[0.1.0-canary.433]: https://github.com/vllnt/maia/compare/v0.1.0-canary.432...v0.1.0-canary.433
[0.1.0-canary.432]: https://github.com/vllnt/maia/compare/v0.1.0-canary.431...v0.1.0-canary.432
[0.1.0-canary.431]: https://github.com/vllnt/maia/compare/v0.1.0-canary.430...v0.1.0-canary.431
[0.1.0-canary.430]: https://github.com/vllnt/maia/compare/v0.1.0-canary.429...v0.1.0-canary.430
[0.1.0-canary.429]: https://github.com/vllnt/maia/compare/v0.1.0-canary.428...v0.1.0-canary.429
[0.1.0-canary.428]: https://github.com/vllnt/maia/compare/v0.1.0-canary.427...v0.1.0-canary.428
[0.1.0-canary.427]: https://github.com/vllnt/maia/compare/v0.1.0-canary.426...v0.1.0-canary.427
[0.1.0-canary.426]: https://github.com/vllnt/maia/compare/v0.1.0-canary.425...v0.1.0-canary.426
[0.1.0-canary.425]: https://github.com/vllnt/maia/compare/v0.1.0-canary.424...v0.1.0-canary.425
[0.1.0-canary.424]: https://github.com/vllnt/maia/compare/v0.1.0-canary.423...v0.1.0-canary.424
[0.1.0-canary.423]: https://github.com/vllnt/maia/compare/v0.1.0-canary.422...v0.1.0-canary.423
[0.1.0-canary.422]: https://github.com/vllnt/maia/compare/v0.1.0-canary.421...v0.1.0-canary.422
[0.1.0-canary.421]: https://github.com/vllnt/maia/compare/v0.1.0-canary.420...v0.1.0-canary.421
[0.1.0-canary.420]: https://github.com/vllnt/maia/compare/v0.1.0-canary.419...v0.1.0-canary.420
[0.1.0-canary.419]: https://github.com/vllnt/maia/compare/v0.1.0-canary.418...v0.1.0-canary.419
[0.1.0-canary.418]: https://github.com/vllnt/maia/compare/v0.1.0-canary.417...v0.1.0-canary.418
[0.1.0-canary.417]: https://github.com/vllnt/maia/compare/v0.1.0-canary.416...v0.1.0-canary.417
[0.1.0-canary.416]: https://github.com/vllnt/maia/compare/v0.1.0-canary.415...v0.1.0-canary.416
[0.1.0-canary.415]: https://github.com/vllnt/maia/compare/v0.1.0-canary.414...v0.1.0-canary.415
[0.1.0-canary.414]: https://github.com/vllnt/maia/compare/v0.1.0-canary.413...v0.1.0-canary.414
[0.1.0-canary.413]: https://github.com/vllnt/maia/compare/v0.1.0-canary.412...v0.1.0-canary.413
[0.1.0-canary.412]: https://github.com/vllnt/maia/compare/v0.1.0-canary.411...v0.1.0-canary.412
[0.1.0-canary.411]: https://github.com/vllnt/maia/compare/v0.1.0-canary.410...v0.1.0-canary.411
[0.1.0-canary.410]: https://github.com/vllnt/maia/compare/v0.1.0-canary.409...v0.1.0-canary.410
[0.1.0-canary.409]: https://github.com/vllnt/maia/compare/v0.1.0-canary.408...v0.1.0-canary.409
[0.1.0-canary.408]: https://github.com/vllnt/maia/compare/v0.1.0-canary.407...v0.1.0-canary.408
[0.1.0-canary.407]: https://github.com/vllnt/maia/compare/v0.1.0-canary.406...v0.1.0-canary.407
[0.1.0-canary.406]: https://github.com/vllnt/maia/compare/v0.1.0-canary.405...v0.1.0-canary.406
[0.1.0-canary.405]: https://github.com/vllnt/maia/compare/v0.1.0-canary.404...v0.1.0-canary.405
[0.1.0-canary.404]: https://github.com/vllnt/maia/compare/v0.1.0-canary.403...v0.1.0-canary.404
[0.1.0-canary.403]: https://github.com/vllnt/maia/compare/v0.1.0-canary.402...v0.1.0-canary.403
[0.1.0-canary.402]: https://github.com/vllnt/maia/compare/v0.1.0-canary.401...v0.1.0-canary.402
[0.1.0-canary.401]: https://github.com/vllnt/maia/compare/v0.1.0-canary.400...v0.1.0-canary.401
[0.1.0-canary.400]: https://github.com/vllnt/maia/compare/v0.1.0-canary.399...v0.1.0-canary.400
[0.1.0-canary.399]: https://github.com/vllnt/maia/compare/v0.1.0-canary.398...v0.1.0-canary.399
[0.1.0-canary.398]: https://github.com/vllnt/maia/compare/v0.1.0-canary.397...v0.1.0-canary.398
[0.1.0-canary.397]: https://github.com/vllnt/maia/compare/v0.1.0-canary.396...v0.1.0-canary.397
[0.1.0-canary.396]: https://github.com/vllnt/maia/compare/v0.1.0-canary.395...v0.1.0-canary.396
[0.1.0-canary.395]: https://github.com/vllnt/maia/compare/v0.1.0-canary.394...v0.1.0-canary.395
[0.1.0-canary.394]: https://github.com/vllnt/maia/compare/v0.1.0-canary.392...v0.1.0-canary.394
[0.1.0-canary.392]: https://github.com/vllnt/maia/compare/v0.1.0-canary.391...v0.1.0-canary.392
[0.1.0-canary.391]: https://github.com/vllnt/maia/compare/v0.1.0-canary.390...v0.1.0-canary.391
[0.1.0-canary.390]: https://github.com/vllnt/maia/compare/v0.1.0-canary.389...v0.1.0-canary.390
[0.1.0-canary.389]: https://github.com/vllnt/maia/compare/v0.1.0-canary.388...v0.1.0-canary.389
[0.1.0-canary.388]: https://github.com/vllnt/maia/compare/v0.1.0-canary.387...v0.1.0-canary.388
[0.1.0-canary.387]: https://github.com/vllnt/maia/compare/v0.1.0-canary.386...v0.1.0-canary.387
[0.1.0-canary.386]: https://github.com/vllnt/maia/compare/v0.1.0-canary.385...v0.1.0-canary.386
[0.1.0-canary.385]: https://github.com/vllnt/maia/compare/v0.1.0-canary.384...v0.1.0-canary.385
[0.1.0-canary.384]: https://github.com/vllnt/maia/compare/v0.1.0-canary.383...v0.1.0-canary.384
[0.1.0-canary.383]: https://github.com/vllnt/maia/compare/v0.1.0-canary.382...v0.1.0-canary.383
[0.1.0-canary.382]: https://github.com/vllnt/maia/compare/v0.1.0-canary.381...v0.1.0-canary.382
[0.1.0-canary.381]: https://github.com/vllnt/maia/compare/v0.1.0-canary.380...v0.1.0-canary.381
[0.1.0-canary.380]: https://github.com/vllnt/maia/compare/v0.1.0-canary.378...v0.1.0-canary.380
[0.1.0-canary.378]: https://github.com/vllnt/maia/compare/v0.1.0-canary.377...v0.1.0-canary.378
[0.1.0-canary.377]: https://github.com/vllnt/maia/compare/v0.1.0-canary.376...v0.1.0-canary.377
[0.1.0-canary.376]: https://github.com/vllnt/maia/compare/v0.1.0-canary.375...v0.1.0-canary.376
[0.1.0-canary.375]: https://github.com/vllnt/maia/compare/v0.1.0-canary.374...v0.1.0-canary.375
[0.1.0-canary.374]: https://github.com/vllnt/maia/compare/v0.1.0-canary.373...v0.1.0-canary.374
[0.1.0-canary.373]: https://github.com/vllnt/maia/compare/v0.1.0-canary.372...v0.1.0-canary.373
[0.1.0-canary.372]: https://github.com/vllnt/maia/compare/v0.1.0-canary.371...v0.1.0-canary.372
[0.1.0-canary.371]: https://github.com/vllnt/maia/compare/v0.1.0-canary.370...v0.1.0-canary.371
[0.1.0-canary.370]: https://github.com/vllnt/maia/compare/v0.1.0-canary.369...v0.1.0-canary.370
[0.1.0-canary.369]: https://github.com/vllnt/maia/compare/v0.1.0-canary.368...v0.1.0-canary.369
[0.1.0-canary.368]: https://github.com/vllnt/maia/compare/v0.1.0-canary.367...v0.1.0-canary.368
[0.1.0-canary.367]: https://github.com/vllnt/maia/compare/v0.1.0-canary.366...v0.1.0-canary.367
[0.1.0-canary.366]: https://github.com/vllnt/maia/compare/v0.1.0-canary.365...v0.1.0-canary.366
[0.1.0-canary.365]: https://github.com/vllnt/maia/compare/v0.1.0-canary.364...v0.1.0-canary.365
[0.1.0-canary.364]: https://github.com/vllnt/maia/compare/v0.1.0-canary.363...v0.1.0-canary.364
[0.1.0-canary.363]: https://github.com/vllnt/maia/compare/v0.1.0-canary.362...v0.1.0-canary.363
[0.1.0-canary.362]: https://github.com/vllnt/maia/compare/v0.1.0-canary.361...v0.1.0-canary.362
[0.1.0-canary.361]: https://github.com/vllnt/maia/compare/v0.1.0-canary.360...v0.1.0-canary.361
[0.1.0-canary.360]: https://github.com/vllnt/maia/compare/v0.1.0-canary.359...v0.1.0-canary.360
[0.1.0-canary.359]: https://github.com/vllnt/maia/compare/v0.1.0-canary.358...v0.1.0-canary.359
[0.1.0-canary.358]: https://github.com/vllnt/maia/compare/v0.1.0-canary.357...v0.1.0-canary.358
[0.1.0-canary.357]: https://github.com/vllnt/maia/compare/v0.1.0-canary.356...v0.1.0-canary.357
[0.1.0-canary.356]: https://github.com/vllnt/maia/compare/v0.1.0-canary.355...v0.1.0-canary.356
[0.1.0-canary.355]: https://github.com/vllnt/maia/compare/v0.1.0-canary.354...v0.1.0-canary.355
[0.1.0-canary.354]: https://github.com/vllnt/maia/compare/v0.1.0-canary.353...v0.1.0-canary.354
[0.1.0-canary.353]: https://github.com/vllnt/maia/compare/v0.1.0-canary.352...v0.1.0-canary.353
[0.1.0-canary.352]: https://github.com/vllnt/maia/compare/v0.1.0-canary.351...v0.1.0-canary.352
[0.1.0-canary.351]: https://github.com/vllnt/maia/compare/v0.1.0-canary.350...v0.1.0-canary.351
[0.1.0-canary.350]: https://github.com/vllnt/maia/compare/v0.1.0-canary.349...v0.1.0-canary.350
[0.1.0-canary.349]: https://github.com/vllnt/maia/compare/v0.1.0-canary.348...v0.1.0-canary.349
[0.1.0-canary.348]: https://github.com/vllnt/maia/compare/v0.1.0-canary.347...v0.1.0-canary.348
[0.1.0-canary.347]: https://github.com/vllnt/maia/compare/v0.1.0-canary.346...v0.1.0-canary.347
[0.1.0-canary.346]: https://github.com/vllnt/maia/compare/v0.1.0-canary.345...v0.1.0-canary.346
[0.1.0-canary.345]: https://github.com/vllnt/maia/compare/v0.1.0-canary.344...v0.1.0-canary.345
[0.1.0-canary.344]: https://github.com/vllnt/maia/compare/v0.1.0-canary.343...v0.1.0-canary.344
[0.1.0-canary.343]: https://github.com/vllnt/maia/compare/v0.1.0-canary.342...v0.1.0-canary.343
[0.1.0-canary.342]: https://github.com/vllnt/maia/compare/v0.1.0-canary.341...v0.1.0-canary.342
[0.1.0-canary.341]: https://github.com/vllnt/maia/compare/v0.1.0-canary.340...v0.1.0-canary.341
[0.1.0-canary.340]: https://github.com/vllnt/maia/compare/v0.1.0-canary.339...v0.1.0-canary.340
[0.1.0-canary.339]: https://github.com/vllnt/maia/compare/v0.1.0-canary.338...v0.1.0-canary.339
[0.1.0-canary.338]: https://github.com/vllnt/maia/compare/v0.1.0-canary.337...v0.1.0-canary.338
[0.1.0-canary.337]: https://github.com/vllnt/maia/compare/v0.1.0-canary.336...v0.1.0-canary.337
[0.1.0-canary.336]: https://github.com/vllnt/maia/compare/v0.1.0-canary.335...v0.1.0-canary.336
[0.1.0-canary.335]: https://github.com/vllnt/maia/compare/v0.1.0-canary.334...v0.1.0-canary.335
[0.1.0-canary.334]: https://github.com/vllnt/maia/compare/v0.1.0-canary.333...v0.1.0-canary.334
[0.1.0-canary.333]: https://github.com/vllnt/maia/compare/v0.1.0-canary.332...v0.1.0-canary.333
[0.1.0-canary.332]: https://github.com/vllnt/maia/compare/v0.1.0-canary.331...v0.1.0-canary.332
[0.1.0-canary.331]: https://github.com/vllnt/maia/compare/v0.1.0-canary.330...v0.1.0-canary.331
[0.1.0-canary.330]: https://github.com/vllnt/maia/compare/v0.1.0-canary.329...v0.1.0-canary.330
[0.1.0-canary.329]: https://github.com/vllnt/maia/compare/v0.1.0-canary.328...v0.1.0-canary.329
[0.1.0-canary.328]: https://github.com/vllnt/maia/compare/v0.1.0-canary.327...v0.1.0-canary.328
[0.1.0-canary.327]: https://github.com/vllnt/maia/compare/v0.1.0-canary.326...v0.1.0-canary.327
[0.1.0-canary.326]: https://github.com/vllnt/maia/compare/v0.1.0-canary.325...v0.1.0-canary.326
[0.1.0-canary.325]: https://github.com/vllnt/maia/compare/v0.1.0-canary.324...v0.1.0-canary.325
[0.1.0-canary.324]: https://github.com/vllnt/maia/compare/v0.1.0-canary.323...v0.1.0-canary.324
[0.1.0-canary.323]: https://github.com/vllnt/maia/compare/v0.1.0-canary.322...v0.1.0-canary.323
[0.1.0-canary.322]: https://github.com/vllnt/maia/compare/v0.1.0-canary.321...v0.1.0-canary.322
[0.1.0-canary.321]: https://github.com/vllnt/maia/compare/v0.1.0-canary.320...v0.1.0-canary.321
[0.1.0-canary.320]: https://github.com/vllnt/maia/compare/v0.1.0-canary.319...v0.1.0-canary.320
[0.1.0-canary.319]: https://github.com/vllnt/maia/compare/v0.1.0-canary.318...v0.1.0-canary.319
[0.1.0-canary.318]: https://github.com/vllnt/maia/compare/v0.1.0-canary.317...v0.1.0-canary.318
[0.1.0-canary.317]: https://github.com/vllnt/maia/compare/v0.1.0-canary.316...v0.1.0-canary.317
[0.1.0-canary.316]: https://github.com/vllnt/maia/compare/v0.1.0-canary.315...v0.1.0-canary.316
[0.1.0-canary.315]: https://github.com/vllnt/maia/compare/v0.1.0-canary.314...v0.1.0-canary.315
[0.1.0-canary.314]: https://github.com/vllnt/maia/compare/v0.1.0-canary.312...v0.1.0-canary.314
[0.1.0-canary.312]: https://github.com/vllnt/maia/compare/v0.1.0-canary.311...v0.1.0-canary.312
[0.1.0-canary.311]: https://github.com/vllnt/maia/compare/v0.1.0-canary.310...v0.1.0-canary.311
[0.1.0-canary.310]: https://github.com/vllnt/maia/compare/v0.1.0-canary.309...v0.1.0-canary.310
[0.1.0-canary.309]: https://github.com/vllnt/maia/compare/v0.1.0-canary.308...v0.1.0-canary.309
[0.1.0-canary.308]: https://github.com/vllnt/maia/compare/v0.1.0-canary.307...v0.1.0-canary.308
[0.1.0-canary.307]: https://github.com/vllnt/maia/compare/v0.1.0-canary.306...v0.1.0-canary.307
[0.1.0-canary.306]: https://github.com/vllnt/maia/compare/v0.1.0-canary.305...v0.1.0-canary.306
[0.1.0-canary.305]: https://github.com/vllnt/maia/compare/v0.1.0-canary.304...v0.1.0-canary.305
[0.1.0-canary.304]: https://github.com/vllnt/maia/compare/v0.1.0-canary.303...v0.1.0-canary.304
[0.1.0-canary.303]: https://github.com/vllnt/maia/compare/v0.1.0-canary.302...v0.1.0-canary.303
[0.1.0-canary.302]: https://github.com/vllnt/maia/compare/v0.1.0-canary.301...v0.1.0-canary.302
[0.1.0-canary.301]: https://github.com/vllnt/maia/compare/v0.1.0-canary.300...v0.1.0-canary.301
[0.1.0-canary.300]: https://github.com/vllnt/maia/compare/v0.1.0-canary.299...v0.1.0-canary.300
[0.1.0-canary.299]: https://github.com/vllnt/maia/compare/v0.1.0-canary.298...v0.1.0-canary.299
[0.1.0-canary.298]: https://github.com/vllnt/maia/compare/v0.1.0-canary.297...v0.1.0-canary.298
[0.1.0-canary.297]: https://github.com/vllnt/maia/compare/v0.1.0-canary.296...v0.1.0-canary.297
[0.1.0-canary.296]: https://github.com/vllnt/maia/compare/v0.1.0-canary.295...v0.1.0-canary.296
[0.1.0-canary.295]: https://github.com/vllnt/maia/compare/v0.1.0-canary.294...v0.1.0-canary.295
[0.1.0-canary.294]: https://github.com/vllnt/maia/compare/v0.1.0-canary.293...v0.1.0-canary.294
[0.1.0-canary.293]: https://github.com/vllnt/maia/compare/v0.1.0-canary.292...v0.1.0-canary.293
[0.1.0-canary.292]: https://github.com/vllnt/maia/compare/v0.1.0-canary.291...v0.1.0-canary.292
[0.1.0-canary.291]: https://github.com/vllnt/maia/compare/v0.1.0-canary.290...v0.1.0-canary.291
[0.1.0-canary.290]: https://github.com/vllnt/maia/compare/v0.1.0-canary.289...v0.1.0-canary.290
[0.1.0-canary.289]: https://github.com/vllnt/maia/compare/v0.1.0-canary.288...v0.1.0-canary.289
[0.1.0-canary.288]: https://github.com/vllnt/maia/compare/v0.1.0-canary.287...v0.1.0-canary.288
[0.1.0-canary.287]: https://github.com/vllnt/maia/compare/v0.1.0-canary.286...v0.1.0-canary.287
[0.1.0-canary.286]: https://github.com/vllnt/maia/compare/v0.1.0-canary.285...v0.1.0-canary.286
[0.1.0-canary.285]: https://github.com/vllnt/maia/compare/v0.1.0-canary.284...v0.1.0-canary.285
[0.1.0-canary.284]: https://github.com/vllnt/maia/compare/v0.1.0-canary.283...v0.1.0-canary.284
[0.1.0-canary.283]: https://github.com/vllnt/maia/compare/v0.1.0-canary.282...v0.1.0-canary.283
[0.1.0-canary.282]: https://github.com/vllnt/maia/compare/v0.1.0-canary.281...v0.1.0-canary.282
[0.1.0-canary.281]: https://github.com/vllnt/maia/compare/v0.1.0-canary.280...v0.1.0-canary.281
[0.1.0-canary.280]: https://github.com/vllnt/maia/compare/v0.1.0-canary.279...v0.1.0-canary.280
[0.1.0-canary.279]: https://github.com/vllnt/maia/compare/v0.1.0-canary.278...v0.1.0-canary.279
[0.1.0-canary.278]: https://github.com/vllnt/maia/compare/v0.1.0-canary.277...v0.1.0-canary.278
[0.1.0-canary.277]: https://github.com/vllnt/maia/compare/v0.1.0-canary.275...v0.1.0-canary.277
[0.1.0-canary.275]: https://github.com/vllnt/maia/compare/v0.1.0-canary.274...v0.1.0-canary.275
[0.1.0-canary.274]: https://github.com/vllnt/maia/compare/v0.1.0-canary.273...v0.1.0-canary.274
[0.1.0-canary.273]: https://github.com/vllnt/maia/compare/v0.1.0-canary.272...v0.1.0-canary.273
[0.1.0-canary.272]: https://github.com/vllnt/maia/compare/v0.1.0-canary.271...v0.1.0-canary.272
[0.1.0-canary.271]: https://github.com/vllnt/maia/compare/v0.1.0-canary.270...v0.1.0-canary.271
[0.1.0-canary.270]: https://github.com/vllnt/maia/compare/v0.1.0-canary.269...v0.1.0-canary.270
[0.1.0-canary.269]: https://github.com/vllnt/maia/compare/v0.1.0-canary.268...v0.1.0-canary.269
[0.1.0-canary.268]: https://github.com/vllnt/maia/compare/v0.1.0-canary.267...v0.1.0-canary.268
[0.1.0-canary.267]: https://github.com/vllnt/maia/compare/v0.1.0-canary.266...v0.1.0-canary.267
[0.1.0-canary.266]: https://github.com/vllnt/maia/compare/v0.1.0-canary.265...v0.1.0-canary.266
[0.1.0-canary.265]: https://github.com/vllnt/maia/compare/v0.1.0-canary.264...v0.1.0-canary.265
[0.1.0-canary.264]: https://github.com/vllnt/maia/compare/v0.1.0-canary.263...v0.1.0-canary.264
[0.1.0-canary.263]: https://github.com/vllnt/maia/compare/v0.1.0-canary.262...v0.1.0-canary.263
[0.1.0-canary.262]: https://github.com/vllnt/maia/compare/v0.1.0-canary.261...v0.1.0-canary.262
[0.1.0-canary.261]: https://github.com/vllnt/maia/compare/v0.1.0-canary.260...v0.1.0-canary.261
[0.1.0-canary.260]: https://github.com/vllnt/maia/compare/v0.1.0-canary.259...v0.1.0-canary.260
[0.1.0-canary.259]: https://github.com/vllnt/maia/compare/v0.1.0-canary.258...v0.1.0-canary.259
[0.1.0-canary.258]: https://github.com/vllnt/maia/compare/v0.1.0-canary.257...v0.1.0-canary.258
[0.1.0-canary.257]: https://github.com/vllnt/maia/compare/v0.1.0-canary.256...v0.1.0-canary.257
[0.1.0-canary.256]: https://github.com/vllnt/maia/compare/v0.1.0-canary.255...v0.1.0-canary.256
[0.1.0-canary.255]: https://github.com/vllnt/maia/compare/v0.1.0-canary.254...v0.1.0-canary.255
[0.1.0-canary.254]: https://github.com/vllnt/maia/compare/v0.1.0-canary.253...v0.1.0-canary.254
[0.1.0-canary.253]: https://github.com/vllnt/maia/compare/v0.1.0-canary.252...v0.1.0-canary.253
[0.1.0-canary.252]: https://github.com/vllnt/maia/compare/v0.1.0-canary.251...v0.1.0-canary.252
[0.1.0-canary.251]: https://github.com/vllnt/maia/compare/v0.1.0-canary.250...v0.1.0-canary.251
[0.1.0-canary.250]: https://github.com/vllnt/maia/compare/v0.1.0-canary.249...v0.1.0-canary.250
[0.1.0-canary.249]: https://github.com/vllnt/maia/compare/v0.1.0-canary.248...v0.1.0-canary.249
[0.1.0-canary.248]: https://github.com/vllnt/maia/compare/v0.1.0-canary.247...v0.1.0-canary.248
[0.1.0-canary.247]: https://github.com/vllnt/maia/compare/v0.1.0-canary.246...v0.1.0-canary.247
[0.1.0-canary.246]: https://github.com/vllnt/maia/compare/v0.1.0-canary.245...v0.1.0-canary.246
[0.1.0-canary.245]: https://github.com/vllnt/maia/compare/v0.1.0-canary.244...v0.1.0-canary.245
[0.1.0-canary.244]: https://github.com/vllnt/maia/compare/v0.1.0-canary.243...v0.1.0-canary.244
[0.1.0-canary.243]: https://github.com/vllnt/maia/compare/v0.1.0-canary.242...v0.1.0-canary.243
[0.1.0-canary.242]: https://github.com/vllnt/maia/compare/v0.1.0-canary.241...v0.1.0-canary.242
[0.1.0-canary.241]: https://github.com/vllnt/maia/compare/v0.1.0-canary.240...v0.1.0-canary.241
[0.1.0-canary.240]: https://github.com/vllnt/maia/compare/v0.1.0-canary.239...v0.1.0-canary.240
[0.1.0-canary.239]: https://github.com/vllnt/maia/compare/v0.1.0-canary.238...v0.1.0-canary.239
[0.1.0-canary.238]: https://github.com/vllnt/maia/compare/v0.1.0-canary.237...v0.1.0-canary.238
[0.1.0-canary.237]: https://github.com/vllnt/maia/compare/v0.1.0-canary.236...v0.1.0-canary.237
[0.1.0-canary.236]: https://github.com/vllnt/maia/compare/v0.1.0-canary.235...v0.1.0-canary.236
[0.1.0-canary.235]: https://github.com/vllnt/maia/compare/v0.1.0-canary.234...v0.1.0-canary.235
[0.1.0-canary.234]: https://github.com/vllnt/maia/compare/v0.1.0-canary.233...v0.1.0-canary.234
[0.1.0-canary.233]: https://github.com/vllnt/maia/compare/v0.1.0-canary.232...v0.1.0-canary.233
[0.1.0-canary.232]: https://github.com/vllnt/maia/compare/v0.1.0-canary.231...v0.1.0-canary.232
[0.1.0-canary.231]: https://github.com/vllnt/maia/compare/v0.1.0-canary.230...v0.1.0-canary.231
[0.1.0-canary.230]: https://github.com/vllnt/maia/compare/v0.1.0-canary.229...v0.1.0-canary.230
[0.1.0-canary.229]: https://github.com/vllnt/maia/compare/v0.1.0-canary.228...v0.1.0-canary.229
[0.1.0-canary.228]: https://github.com/vllnt/maia/compare/v0.1.0-canary.227...v0.1.0-canary.228
[0.1.0-canary.227]: https://github.com/vllnt/maia/compare/v0.1.0-canary.226...v0.1.0-canary.227
[0.1.0-canary.226]: https://github.com/vllnt/maia/compare/v0.1.0-canary.225...v0.1.0-canary.226
[0.1.0-canary.225]: https://github.com/vllnt/maia/compare/v0.1.0-canary.224...v0.1.0-canary.225
[0.1.0-canary.224]: https://github.com/vllnt/maia/compare/v0.1.0-canary.223...v0.1.0-canary.224
[0.1.0-canary.223]: https://github.com/vllnt/maia/compare/v0.1.0-canary.222...v0.1.0-canary.223
[0.1.0-canary.222]: https://github.com/vllnt/maia/compare/v0.1.0-canary.220...v0.1.0-canary.222
[0.1.0-canary.220]: https://github.com/vllnt/maia/compare/v0.1.0-canary.218...v0.1.0-canary.220
[0.1.0-canary.218]: https://github.com/vllnt/maia/compare/v0.1.0-canary.217...v0.1.0-canary.218
[0.1.0-canary.217]: https://github.com/vllnt/maia/compare/v0.1.0-canary.216...v0.1.0-canary.217
[0.1.0-canary.216]: https://github.com/vllnt/maia/compare/v0.1.0-canary.215...v0.1.0-canary.216
[0.1.0-canary.215]: https://github.com/vllnt/maia/compare/v0.1.0-canary.214...v0.1.0-canary.215
[0.1.0-canary.214]: https://github.com/vllnt/maia/compare/v0.1.0-canary.213...v0.1.0-canary.214
[0.1.0-canary.213]: https://github.com/vllnt/maia/compare/v0.1.0-canary.212...v0.1.0-canary.213
[0.1.0-canary.212]: https://github.com/vllnt/maia/compare/v0.1.0-canary.211...v0.1.0-canary.212
[0.1.0-canary.211]: https://github.com/vllnt/maia/compare/v0.1.0-canary.210...v0.1.0-canary.211
[0.1.0-canary.210]: https://github.com/vllnt/maia/compare/v0.1.0-canary.209...v0.1.0-canary.210
[0.1.0-canary.209]: https://github.com/vllnt/maia/compare/v0.1.0-canary.208...v0.1.0-canary.209
[0.1.0-canary.208]: https://github.com/vllnt/maia/compare/v0.1.0-canary.207...v0.1.0-canary.208
[0.1.0-canary.207]: https://github.com/vllnt/maia/compare/v0.1.0-canary.206...v0.1.0-canary.207
[0.1.0-canary.206]: https://github.com/vllnt/maia/compare/v0.1.0-canary.205...v0.1.0-canary.206
[0.1.0-canary.205]: https://github.com/vllnt/maia/compare/v0.1.0-canary.204...v0.1.0-canary.205
[0.1.0-canary.204]: https://github.com/vllnt/maia/compare/v0.1.0-canary.203...v0.1.0-canary.204
[0.1.0-canary.203]: https://github.com/vllnt/maia/compare/v0.1.0-canary.202...v0.1.0-canary.203
[0.1.0-canary.202]: https://github.com/vllnt/maia/compare/v0.1.0-canary.201...v0.1.0-canary.202
[0.1.0-canary.201]: https://github.com/vllnt/maia/compare/v0.1.0-canary.200...v0.1.0-canary.201
[0.1.0-canary.200]: https://github.com/vllnt/maia/compare/v0.1.0-canary.199...v0.1.0-canary.200
[0.1.0-canary.199]: https://github.com/vllnt/maia/compare/v0.1.0-canary.198...v0.1.0-canary.199
[0.1.0-canary.198]: https://github.com/vllnt/maia/compare/v0.1.0-canary.197...v0.1.0-canary.198
[0.1.0-canary.197]: https://github.com/vllnt/maia/compare/v0.1.0-canary.196...v0.1.0-canary.197
[0.1.0-canary.196]: https://github.com/vllnt/maia/compare/v0.1.0-canary.195...v0.1.0-canary.196
[0.1.0-canary.195]: https://github.com/vllnt/maia/compare/v0.1.0-canary.194...v0.1.0-canary.195
[0.1.0-canary.194]: https://github.com/vllnt/maia/compare/v0.1.0-canary.193...v0.1.0-canary.194
[0.1.0-canary.193]: https://github.com/vllnt/maia/compare/v0.1.0-canary.192...v0.1.0-canary.193
[0.1.0-canary.192]: https://github.com/vllnt/maia/compare/v0.1.0-canary.191...v0.1.0-canary.192
[0.1.0-canary.191]: https://github.com/vllnt/maia/compare/v0.1.0-canary.190...v0.1.0-canary.191
[0.1.0-canary.190]: https://github.com/vllnt/maia/compare/v0.1.0-canary.189...v0.1.0-canary.190
[0.1.0-canary.189]: https://github.com/vllnt/maia/compare/v0.1.0-canary.188...v0.1.0-canary.189
[0.1.0-canary.188]: https://github.com/vllnt/maia/compare/v0.1.0-canary.187...v0.1.0-canary.188
[0.1.0-canary.187]: https://github.com/vllnt/maia/compare/v0.1.0-canary.186...v0.1.0-canary.187
[0.1.0-canary.186]: https://github.com/vllnt/maia/compare/v0.1.0-canary.185...v0.1.0-canary.186
[0.1.0-canary.185]: https://github.com/vllnt/maia/compare/v0.1.0-canary.184...v0.1.0-canary.185
[0.1.0-canary.184]: https://github.com/vllnt/maia/compare/v0.1.0-canary.183...v0.1.0-canary.184
[0.1.0-canary.183]: https://github.com/vllnt/maia/compare/v0.1.0-canary.182...v0.1.0-canary.183
[0.1.0-canary.182]: https://github.com/vllnt/maia/compare/v0.1.0-canary.181...v0.1.0-canary.182
[0.1.0-canary.181]: https://github.com/vllnt/maia/compare/v0.1.0-canary.180...v0.1.0-canary.181
[0.1.0-canary.180]: https://github.com/vllnt/maia/compare/v0.1.0-canary.179...v0.1.0-canary.180
[0.1.0-canary.179]: https://github.com/vllnt/maia/compare/v0.1.0-canary.178...v0.1.0-canary.179
[0.1.0-canary.178]: https://github.com/vllnt/maia/compare/v0.1.0-canary.177...v0.1.0-canary.178
[0.1.0-canary.177]: https://github.com/vllnt/maia/compare/v0.1.0-canary.176...v0.1.0-canary.177
[0.1.0-canary.176]: https://github.com/vllnt/maia/compare/v0.1.0-canary.175...v0.1.0-canary.176
[0.1.0-canary.175]: https://github.com/vllnt/maia/compare/v0.1.0-canary.174...v0.1.0-canary.175
[0.1.0-canary.174]: https://github.com/vllnt/maia/compare/v0.1.0-canary.173...v0.1.0-canary.174
[0.1.0-canary.173]: https://github.com/vllnt/maia/compare/v0.1.0-canary.172...v0.1.0-canary.173
[0.1.0-canary.172]: https://github.com/vllnt/maia/compare/v0.1.0-canary.171...v0.1.0-canary.172
[0.1.0-canary.171]: https://github.com/vllnt/maia/compare/v0.1.0-canary.170...v0.1.0-canary.171
[0.1.0-canary.170]: https://github.com/vllnt/maia/compare/v0.1.0-canary.169...v0.1.0-canary.170
[0.1.0-canary.169]: https://github.com/vllnt/maia/compare/v0.1.0-canary.168...v0.1.0-canary.169
[0.1.0-canary.168]: https://github.com/vllnt/maia/compare/v0.1.0-canary.167...v0.1.0-canary.168
[0.1.0-canary.167]: https://github.com/vllnt/maia/compare/v0.1.0-canary.166...v0.1.0-canary.167
[0.1.0-canary.166]: https://github.com/vllnt/maia/compare/v0.1.0-canary.165...v0.1.0-canary.166
[0.1.0-canary.165]: https://github.com/vllnt/maia/compare/v0.1.0-canary.164...v0.1.0-canary.165
[0.1.0-canary.164]: https://github.com/vllnt/maia/compare/v0.1.0-canary.163...v0.1.0-canary.164
[0.1.0-canary.163]: https://github.com/vllnt/maia/compare/v0.1.0-canary.162...v0.1.0-canary.163
[0.1.0-canary.162]: https://github.com/vllnt/maia/compare/v0.1.0-canary.161...v0.1.0-canary.162
[0.1.0-canary.161]: https://github.com/vllnt/maia/compare/v0.1.0-canary.160...v0.1.0-canary.161
[0.1.0-canary.160]: https://github.com/vllnt/maia/compare/v0.1.0-canary.159...v0.1.0-canary.160
[0.1.0-canary.159]: https://github.com/vllnt/maia/compare/v0.1.0-canary.158...v0.1.0-canary.159
[0.1.0-canary.158]: https://github.com/vllnt/maia/compare/v0.1.0-canary.157...v0.1.0-canary.158
[0.1.0-canary.157]: https://github.com/vllnt/maia/compare/v0.1.0-canary.156...v0.1.0-canary.157
[0.1.0-canary.156]: https://github.com/vllnt/maia/compare/v0.1.0-canary.155...v0.1.0-canary.156
[0.1.0-canary.155]: https://github.com/vllnt/maia/compare/v0.1.0-canary.154...v0.1.0-canary.155
[0.1.0-canary.154]: https://github.com/vllnt/maia/compare/v0.1.0-canary.153...v0.1.0-canary.154
[0.1.0-canary.153]: https://github.com/vllnt/maia/compare/v0.1.0-canary.152...v0.1.0-canary.153
[0.1.0-canary.152]: https://github.com/vllnt/maia/compare/v0.1.0-canary.151...v0.1.0-canary.152
[0.1.0-canary.151]: https://github.com/vllnt/maia/compare/v0.1.0-canary.150...v0.1.0-canary.151
[0.1.0-canary.150]: https://github.com/vllnt/maia/compare/v0.1.0-canary.149...v0.1.0-canary.150
[0.1.0-canary.149]: https://github.com/vllnt/maia/compare/v0.1.0-canary.148...v0.1.0-canary.149
[0.1.0-canary.148]: https://github.com/vllnt/maia/compare/v0.1.0-canary.147...v0.1.0-canary.148
[0.1.0-canary.147]: https://github.com/vllnt/maia/compare/v0.1.0-canary.146...v0.1.0-canary.147
[0.1.0-canary.146]: https://github.com/vllnt/maia/compare/v0.1.0-canary.145...v0.1.0-canary.146
[0.1.0-canary.145]: https://github.com/vllnt/maia/compare/v0.1.0-canary.144...v0.1.0-canary.145
[0.1.0-canary.144]: https://github.com/vllnt/maia/compare/v0.1.0-canary.143...v0.1.0-canary.144
[0.1.0-canary.143]: https://github.com/vllnt/maia/compare/v0.1.0-canary.142...v0.1.0-canary.143
[0.1.0-canary.142]: https://github.com/vllnt/maia/compare/v0.1.0-canary.140...v0.1.0-canary.142
[0.1.0-canary.140]: https://github.com/vllnt/maia/compare/v0.1.0-canary.139...v0.1.0-canary.140
[0.1.0-canary.139]: https://github.com/vllnt/maia/compare/v0.1.0-canary.138...v0.1.0-canary.139
[0.1.0-canary.138]: https://github.com/vllnt/maia/compare/v0.1.0-canary.137...v0.1.0-canary.138
[0.1.0-canary.137]: https://github.com/vllnt/maia/compare/v0.1.0-canary.136...v0.1.0-canary.137
[0.1.0-canary.136]: https://github.com/vllnt/maia/compare/v0.1.0-canary.135...v0.1.0-canary.136
[0.1.0-canary.135]: https://github.com/vllnt/maia/compare/v0.1.0-canary.134...v0.1.0-canary.135
[0.1.0-canary.134]: https://github.com/vllnt/maia/compare/v0.1.0-canary.133...v0.1.0-canary.134
[0.1.0-canary.133]: https://github.com/vllnt/maia/compare/v0.1.0-canary.132...v0.1.0-canary.133
[0.1.0-canary.132]: https://github.com/vllnt/maia/compare/v0.1.0-canary.131...v0.1.0-canary.132
[0.1.0-canary.131]: https://github.com/vllnt/maia/compare/v0.1.0-canary.130...v0.1.0-canary.131
[0.1.0-canary.130]: https://github.com/vllnt/maia/compare/v0.1.0-canary.129...v0.1.0-canary.130
[0.1.0-canary.129]: https://github.com/vllnt/maia/compare/v0.1.0-canary.128...v0.1.0-canary.129
[0.1.0-canary.128]: https://github.com/vllnt/maia/compare/v0.1.0-canary.127...v0.1.0-canary.128
[0.1.0-canary.127]: https://github.com/vllnt/maia/compare/v0.1.0-canary.126...v0.1.0-canary.127
[0.1.0-canary.126]: https://github.com/vllnt/maia/compare/v0.1.0-canary.125...v0.1.0-canary.126
[0.1.0-canary.125]: https://github.com/vllnt/maia/compare/v0.1.0-canary.124...v0.1.0-canary.125
[0.1.0-canary.124]: https://github.com/vllnt/maia/compare/v0.1.0-canary.123...v0.1.0-canary.124
[0.1.0-canary.123]: https://github.com/vllnt/maia/compare/v0.1.0-canary.122...v0.1.0-canary.123
[0.1.0-canary.122]: https://github.com/vllnt/maia/compare/v0.1.0-canary.121...v0.1.0-canary.122
[0.1.0-canary.121]: https://github.com/vllnt/maia/compare/v0.1.0-canary.120...v0.1.0-canary.121
[0.1.0-canary.120]: https://github.com/vllnt/maia/compare/v0.1.0-canary.119...v0.1.0-canary.120
[0.1.0-canary.119]: https://github.com/vllnt/maia/compare/v0.1.0-canary.118...v0.1.0-canary.119
[0.1.0-canary.118]: https://github.com/vllnt/maia/compare/v0.1.0-canary.117...v0.1.0-canary.118
[0.1.0-canary.117]: https://github.com/vllnt/maia/compare/v0.1.0-canary.116...v0.1.0-canary.117
[0.1.0-canary.116]: https://github.com/vllnt/maia/compare/v0.1.0-canary.115...v0.1.0-canary.116
[0.1.0-canary.115]: https://github.com/vllnt/maia/compare/v0.1.0-canary.114...v0.1.0-canary.115
[0.1.0-canary.114]: https://github.com/vllnt/maia/compare/v0.1.0-canary.113...v0.1.0-canary.114
[0.1.0-canary.113]: https://github.com/vllnt/maia/compare/v0.1.0-canary.112...v0.1.0-canary.113
[0.1.0-canary.112]: https://github.com/vllnt/maia/compare/v0.1.0-canary.111...v0.1.0-canary.112
[0.1.0-canary.111]: https://github.com/vllnt/maia/compare/v0.1.0-canary.110...v0.1.0-canary.111
[0.1.0-canary.110]: https://github.com/vllnt/maia/compare/v0.1.0-canary.109...v0.1.0-canary.110
[0.1.0-canary.109]: https://github.com/vllnt/maia/compare/v0.1.0-canary.108...v0.1.0-canary.109
[0.1.0-canary.108]: https://github.com/vllnt/maia/compare/v0.1.0-canary.106...v0.1.0-canary.108
[0.1.0-canary.106]: https://github.com/vllnt/maia/compare/v0.1.0-canary.105...v0.1.0-canary.106
[0.1.0-canary.105]: https://github.com/vllnt/maia/compare/v0.1.0-canary.104...v0.1.0-canary.105
[0.1.0-canary.104]: https://github.com/vllnt/maia/compare/v0.1.0-canary.103...v0.1.0-canary.104
[0.1.0-canary.103]: https://github.com/vllnt/maia/compare/v0.1.0-canary.102...v0.1.0-canary.103
[0.1.0-canary.102]: https://github.com/vllnt/maia/compare/v0.1.0-canary.101...v0.1.0-canary.102
[0.1.0-canary.101]: https://github.com/vllnt/maia/compare/v0.1.0-canary.100...v0.1.0-canary.101
[0.1.0-canary.100]: https://github.com/vllnt/maia/compare/v0.1.0-canary.99...v0.1.0-canary.100
[0.1.0-canary.99]: https://github.com/vllnt/maia/compare/v0.1.0-canary.98...v0.1.0-canary.99
[0.1.0-canary.98]: https://github.com/vllnt/maia/compare/v0.1.0-canary.97...v0.1.0-canary.98
[0.1.0-canary.97]: https://github.com/vllnt/maia/compare/v0.1.0-canary.96...v0.1.0-canary.97
[0.1.0-canary.96]: https://github.com/vllnt/maia/compare/v0.1.0-canary.95...v0.1.0-canary.96
[0.1.0-canary.95]: https://github.com/vllnt/maia/compare/v0.1.0-canary.94...v0.1.0-canary.95
[0.1.0-canary.94]: https://github.com/vllnt/maia/compare/v0.1.0-canary.93...v0.1.0-canary.94
[0.1.0-canary.93]: https://github.com/vllnt/maia/compare/v0.1.0-canary.92...v0.1.0-canary.93
[0.1.0-canary.92]: https://github.com/vllnt/maia/compare/v0.1.0-canary.91...v0.1.0-canary.92
[0.1.0-canary.91]: https://github.com/vllnt/maia/compare/v0.1.0-canary.90...v0.1.0-canary.91
[0.1.0-canary.90]: https://github.com/vllnt/maia/compare/v0.1.0-canary.89...v0.1.0-canary.90
[0.1.0-canary.89]: https://github.com/vllnt/maia/compare/v0.1.0-canary.88...v0.1.0-canary.89
[0.1.0-canary.88]: https://github.com/vllnt/maia/compare/v0.1.0-canary.86...v0.1.0-canary.88
[0.1.0-canary.86]: https://github.com/vllnt/maia/compare/v0.1.0-canary.84...v0.1.0-canary.86
[0.1.0-canary.84]: https://github.com/vllnt/maia/compare/v0.1.0-canary.83...v0.1.0-canary.84
[0.1.0-canary.83]: https://github.com/vllnt/maia/compare/v0.1.0-canary.82...v0.1.0-canary.83
[0.1.0-canary.82]: https://github.com/vllnt/maia/compare/v0.1.0-canary.81...v0.1.0-canary.82
[0.1.0-canary.81]: https://github.com/vllnt/maia/compare/v0.1.0-canary.80...v0.1.0-canary.81
[0.1.0-canary.80]: https://github.com/vllnt/maia/compare/v0.1.0-canary.79...v0.1.0-canary.80
[0.1.0-canary.79]: https://github.com/vllnt/maia/compare/v0.1.0-canary.78...v0.1.0-canary.79
[0.1.0-canary.78]: https://github.com/vllnt/maia/compare/v0.1.0-canary.77...v0.1.0-canary.78
[0.1.0-canary.77]: https://github.com/vllnt/maia/compare/v0.1.0-canary.76...v0.1.0-canary.77
[0.1.0-canary.76]: https://github.com/vllnt/maia/compare/v0.1.0-canary.75...v0.1.0-canary.76
[0.1.0-canary.75]: https://github.com/vllnt/maia/compare/v0.1.0-canary.74...v0.1.0-canary.75
[0.1.0-canary.74]: https://github.com/vllnt/maia/compare/v0.1.0-canary.73...v0.1.0-canary.74
[0.1.0-canary.73]: https://github.com/vllnt/maia/compare/v0.1.0-canary.72...v0.1.0-canary.73
[0.1.0-canary.72]: https://github.com/vllnt/maia/compare/v0.1.0-canary.71...v0.1.0-canary.72
[0.1.0-canary.71]: https://github.com/vllnt/maia/compare/v0.1.0-canary.70...v0.1.0-canary.71
[0.1.0-canary.70]: https://github.com/vllnt/maia/compare/v0.1.0-canary.69...v0.1.0-canary.70
[0.1.0-canary.69]: https://github.com/vllnt/maia/compare/v0.1.0-canary.68...v0.1.0-canary.69
[0.1.0-canary.68]: https://github.com/vllnt/maia/compare/v0.1.0-canary.66...v0.1.0-canary.68
[0.1.0-canary.66]: https://github.com/vllnt/maia/compare/v0.1.0-canary.65...v0.1.0-canary.66
[0.1.0-canary.65]: https://github.com/vllnt/maia/compare/v0.1.0-canary.64...v0.1.0-canary.65
