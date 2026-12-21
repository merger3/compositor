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
		this.#announceChannels = announceChannels(parsed.data.channels);
		this.#source = new TwitchAnonymousChat(parsed.data.channels);
		new ChatbotLockoutMirror(parsed.data).attach(this.#source);
	}

	async connect() {
		await this.source.connect();
		await this.#connectSender();
	}

	async #connectSender() {
		const channels = this.#announceChannels;
		if (channels.length === 0) {
			console.log(
				`[Chat] Announcements off: ${constants.twitchAnnounceChannelsKey} not set`,
			);
			return;
		}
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
 * Announce channels from the environment. Never falls back to any channel:
 * unset or empty means announcements are off.
 *
 * While testing, posting to a watched (live) channel is refused outright and
 * stops startup. Going live means deliberately removing this check.
 */
function announceChannels(watched: string[]): string[] {
	const channels = (process.env[constants.twitchAnnounceChannelsKey] ?? "")
		.split(",")
		.map((c) => c.trim().toLowerCase().replace(/^#/, ""))
		.filter(Boolean);
	const live = new Set(watched.map((c) => c.toLowerCase()));
	const blocked = channels.filter((c) => live.has(c));
	if (blocked.length > 0) {
		throw new Error(
			`${constants.twitchAnnounceChannelsKey} includes watched (live) channel(s) ${blocked.map((c) => `#${c}`).join(", ")}; announcing there is not allowed`,
		);
	}
	return channels;
}
