export {
  awaitProcfsRead,
  type LifecycleSettlement,
  makeProcfsReadState,
  type ProcfsFileOpener,
  type ProcfsIdentityReadOptions,
  procfsOpenAdmission,
  retainLifecycleAdmissionUntilSettled,
  settleUnstartedRead,
} from "./procfs-read.js";
