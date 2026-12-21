import { readFile, writeFile } from "fs/promises";
import { RefreshingAuthProvider } from "@twurple/auth";
import { ChatClient } from "@twurple/chat";

export interface TwitchSenderOptions {
	clientId: string;
	clientSecret: string;
	tokenPath: string;
	// The only channels this sender will ever post to.
	allowedChannels: string[];
}

/**
 * Posts to Twitch chat as our own bot account (its own Twitch app and token,
 * separate from the chatbot's, so a refresh here never affects the chatbot).
 *
 * Joins and posts only to allowedChannels. say() refuses anything else, so a
 * bug elsewhere can't post to a channel outside TWITCH_ANNOUNCE_CHANNELS.
 */
export class TwitchChatSender {
	#options: TwitchSenderOptions;
	#allowed: Set<string>;
	#chat: ChatClient | undefined;

	constructor(options: TwitchSenderOptions) {
		this.#options = options;
		this.#allowed = new Set(options.allowedChannels.map(normalize));
	}

	async connect(): Promise<void> {
		const { clientId, clientSecret, tokenPath } = this.#options;
		const auth = new RefreshingAuthProvider({ clientId, clientSecret });
		auth.onRefresh(async (_userId, token) => {
			await writeFile(tokenPath, JSON.stringify(token, null, "\t"), "utf-8");
		});
		const token = JSON.parse(await readFile(tokenPath, "utf-8"));
		await auth.addUserForToken(token, ["chat"]);

		this.#chat = new ChatClient({
			authProvider: auth,
			channels: [...this.#allowed],
		});
		this.#chat.onConnect(() =>
			console.log(
				`[Chat] Bot connected; may post to ${[...this.#allowed].map((c) => `#${c}`).join(", ")}`,
			),
		);
		this.#chat.onAuthenticationFailure((text) =>
			console.log(`[Chat] Bot authentication failed: ${text}`),
		);
		this.#chat.connect();
	}

	async disconnect(): Promise<void> {
		this.#chat?.quit();
	}

	async say(channel: string, text: string): Promise<void> {
		const target = normalize(channel);
		if (!this.#allowed.has(target)) {
			throw new Error(`Refusing to post to #${target}: not an allowed channel`);
		}
		if (!this.#chat) throw new Error("Bot chat not connected");
		await this.#chat.say(target, text);
	}
}

function normalize(channel: string): string {
	return channel.toLowerCase().replace(/^#/, "");
}
