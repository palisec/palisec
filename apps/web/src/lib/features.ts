/**
 * Feature flags, fixed when the app is built (next.config.ts passes them to server and browser code alike,
 * so code behind a flag that is off is left out of the browser bundles entirely).
 *
 * RECOVERY_PROVIDER: the recovery provider integration in the console, its API and its public mentions. Off unless FEATURE_RECOVERY_PROVIDER=true.
 * Off keeps the code, the data and the policy rule's enforcement; only what is shown and served changes.
 */
export const RECOVERY_PROVIDER = process.env.FEATURE_RECOVERY_PROVIDER === "true";
