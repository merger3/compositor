import * as z from "zod";

export const TwitchConfigSchema = z.object({
	// Channels the chatbot listens in; lock commands can come from any of them.
	channels: z.array(z.string().min(1)).min(1),
	// Login the chatbot posts as. Only its messages are trusted as lock state.
	chatbotLogin: z.string().min(1),
	// The chatbot's command prefix ('!' in production, '$' in its dev mode).
	commandPrefix: z.string().min(1).default("!"),
});
export type TwitchConfig = z.infer<typeof TwitchConfigSchema>;

export interface CameraLock {
	// Chatbot camera name; matches our camera IDs.
	camera: string;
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

export interface LockoutState {
	// False until the chatbot's lock list has been seen since connecting to
	// chat; while false, writes are refused because a lock could be missed.
	synced: boolean;
	chatConnected: boolean;
	locks: CameraLock[];
	updatedAt: number | null;
}
