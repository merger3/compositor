import { prettifyError } from "zod";

import type { ChatSource } from "@/chat/chat_source";
import { TwitchAnonymousChat } from "@/chat/twitch_anonymous_chat";
import { ChatbotLockoutMirror } from "@/lockouts/chatbot_lockout_mirror";
import { TwitchConfigSchema } from "@/models";

/**
 * Owns the chat connection used to follow the chatbot during migration, and
 * the mirrors fed by it. Read-only today. When the chatbot becomes a client
 * of this API, this manager is what gets removed.
 */
class ChatManager {
	#source: ChatSource | undefined;

	get source(): ChatSource {
		if (!this.#source) throw new Error("Chat not initialized");
		return this.#source;
	}

	initialize(raw: unknown) {
		if (raw === undefined) throw new Error("configs/twitch.json not found");
		const parsed = TwitchConfigSchema.safeParse(raw);
		if (!parsed.success) {
			throw new Error(
				`Invalid configs/twitch.json:\n${prettifyError(parsed.error)}`,
			);
		}
		this.#source = new TwitchAnonymousChat(parsed.data.channels);
		new ChatbotLockoutMirror(parsed.data).attach(this.#source);
	}

	async connect() {
		await this.source.connect();
	}
}

export default new ChatManager();
