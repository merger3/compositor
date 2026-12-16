export const ServiceConfigKey = "service";
export const OBSConfigKey = "obs";
export const LayoutsConfigKey = "layouts";
export const CamerasConfigKey = "cameras";
export const TwitchConfigKey = "twitch";

export const sharedKeyKey = "SHARED_KEY";
export const obsPasswordKey = "OBS_WS_PASSWORD";
// Dev only: "allow" lets writes through before the lock list has been seen.
export const lockoutsUntilSyncedKey = "LOCKOUTS_UNTIL_SYNCED";

// Hono context variables. Modules add their own as they are introduced.
export type Variables = {};

export type Env = {
	Variables: Variables;
};
