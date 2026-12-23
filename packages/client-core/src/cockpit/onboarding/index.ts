export {
  type CliDetection,
  projectAccounts,
  type VendorAccount,
  type VendorSignIn,
} from "./accounts.js";
export { isConfirmableAdoption } from "./adoption.js";
export {
  type Adoptability,
  type DiscoveredRow,
  type DiscoveryView,
  projectDiscovery,
  type ProposedProject,
} from "./discovery.js";
export {
  type Adoption,
  type AdoptionChoice,
  MAX_ADOPTION_BATCH,
  MAX_REGISTRATION_BATCH,
  type Onboarding,
  type OnboardingState,
  type Pending,
  type Registration,
} from "./model.js";
export { firstSessionReady, makeOnboarding } from "./onboarding.js";
