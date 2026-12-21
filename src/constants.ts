export const ServiceConfigKey = "service";
export const OBSConfigKey = "obs";
export const LayoutsConfigKey = "layouts";
export const CamerasConfigKey = "cameras";
export const TwitchConfigKey = "twitch";

export const sharedKeyKey = "SHARED_KEY";
export const obsPasswordKey = "OBS_WS_PASSWORD";
export const twitchClientIdKey = "TWITCH_CLIENT_ID";
export const twitchClientSecretKey = "TWITCH_CLIENT_SECRET";
export const twitchTokenPathKey = "TWITCH_TOKEN_PATH";
// Comma-separated channels the bot announces API changes in. Unset: off.
export const twitchAnnounceChannelsKey = "TWITCH_ANNOUNCE_CHANNELS";
export const defaultTwitchTokenPath = "data/twitch-token.json";

// Hono context variables. Modules add their own as they are introduced.
export type Variables = {};

export type Env = {
	Variables: Variables;
};
