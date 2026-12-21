import { prettifyError } from "zod";

import { existsSync } from "fs";

import * as constants from "@/constants";
import Announcer from "@/chat/announcer";
import type { ChatSource } from "@/chat/chat_source";
import { TwitchChatSender } from "@/chat/twitch_chat_sender";
import { TwitchAnonymousChat } from "@/chat/twitch_anonymous_chat";
import { ChatbotLockoutMirror } from "@/lockouts/chatbot_lockout_mirror";
import { TwitchConfigSchema, type TwitchConfig } from "@/models";

/**
 * Owns the chat connection used to follow the chatbot during migration, and
 * the mirrors fed by it, plus our bot's sender for announcements. When the
 * chatbot becomes a client of this API, this manager is what gets removed.
 */
class ChatManager {
	#source: ChatSource | undefined;
	#sender: TwitchChatSender | undefined;
	#config!: TwitchConfig;
	#announceChannels: string[] = [];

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
		this.#config = parsed.data;
		this.#announceChannels = announceChannels();
		this.#source = new TwitchAnonymousChat(parsed.data.channels);
		new ChatbotLockoutMirror(parsed.data).attach(this.#source);
	}

	async connect() {
		await this.source.connect();
		await this.#connectSender();
	}

	async #connectSender() {
		const clientId = process.env[constants.twitchClientIdKey];
		const clientSecret = process.env[constants.twitchClientSecretKey];
		const tokenPath =
			process.env[constants.twitchTokenPathKey] ||
			constants.defaultTwitchTokenPath;
		if (!clientId || !clientSecret || !existsSync(tokenPath)) {
			console.log(
				`[Chat] Announcements off: needs ${constants.twitchClientIdKey}, ${constants.twitchClientSecretKey} and a token at ${tokenPath} (npm run twitch:auth)`,
			);
			return;
		}
		// With a bot configured, where it posts must be set explicitly.
		const channels = this.#announceChannels;
		if (channels.length === 0) {
			throw new Error(
				`${constants.twitchAnnounceChannelsKey} must be set when the Twitch bot is configured (comma-separated channels to post in)`,
			);
		}
		const sender = new TwitchChatSender({
			clientId,
			clientSecret,
			tokenPath,
			allowedChannels: channels,
		});
		try {
			await sender.connect();
		} catch (err) {
			console.log(`[Chat] Bot connect failed: ${(err as Error).message}`);
			return;
		}
		this.#sender = sender;
		Announcer.setSender(async (text) => {
			for (const channel of channels) await sender.say(channel, text);
		});
	}
}

export default new ChatManager();

/**
 * Announce channels from the environment. Never falls back to any channel;
 * if the bot is configured and this is empty, startup fails.
 */
function announceChannels(): string[] {
	return (process.env[constants.twitchAnnounceChannelsKey] ?? "")
		.split(",")
		.map((c) => c.trim().toLowerCase().replace(/^#/, ""))
		.filter(Boolean);
}
