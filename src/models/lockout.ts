import * as z from "zod";

export const TwitchConfigSchema = z.object({
	// Channels the chatbot listens in; lock commands can come from any of them.
	channels: z.array(z.string().min(1)).min(1),
	// Login the chatbot posts as. Only its messages are trusted as lock state.
	chatbotLogin: z.string().min(1),
	// The chatbot's command prefix ('!' in production, '$' in its dev mode).
	commandPrefix: z.string().min(1).default("!"),
	// Refuse layout changes until the chatbot's lock list has been seen since
	// connecting. Off for now: until we can send !listlocked ourselves, the
	// chatbot is assumed to have no locks until its list shows up in chat.
	requireSyncBeforeWrites: z.boolean().default(false),
});
export type TwitchConfig = z.infer<typeof TwitchConfigSchema>;

// Who owns a lock. "chatbot" locks are mirrored and only change when the
// chatbot's list does; "api" locks will be set through this API.
export type LockSource = "chatbot" | "api";

export interface CameraLock {
	// Camera ID (chatbot camera names match ours).
	camera: string;
	source: LockSource;
	lockedBy?: string;
	// Locked by an admin/superuser ("cam[S]" in the chatbot's list).
	superUser: boolean;
	lockedAt: number;
	// Seconds; 0 means permanent, as in the chatbot.
	duration: number;
	// null when permanent.
	expiresAt: number | null;
	// Computed when read: false once a timed lock has expired.
	active: boolean;
}

export interface SourceStatus {
	connected: boolean;
	// Whether writes wait for this source to be synced.
	required: boolean;
	// False until the source's full lock list has been seen since connecting.
	synced: boolean;
}

export interface LockoutState {
	// False while any external source isn't synced (its locks may be missing).
	synced: boolean;
	// External lock sources (today only the chatbot).
	sources: Record<string, SourceStatus>;
	locks: CameraLock[];
	updatedAt: number | null;
}
