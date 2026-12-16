import type { ChatSource } from "@/chat/chat_source";
import { TwitchAnonymousChat } from "@/chat/twitch_anonymous_chat";
import LockoutManager from "@/managers/lockout_manager";

/**
 * Owns the chat connection used to follow the chatbot during migration.
 * Read-only today. When the chatbot becomes a client of this API, this
 * manager is what gets removed.
 */
class ChatManager {
	#source: ChatSource | undefined;

	get source(): ChatSource {
		if (!this.#source) throw new Error("Chat not initialized");
		return this.#source;
	}

	initialize() {
		const { channels } = LockoutManager.config;
		this.#source = new TwitchAnonymousChat(channels);
		LockoutManager.attach(this.#source);
	}

	async connect() {
		await this.source.connect();
	}
}

export default new ChatManager();
