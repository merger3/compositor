import WebSocket from "ws";

import type { ChatMessage, ChatSource } from "@/chat/chat_source";

const ircUrl = "wss://irc-ws.chat.twitch.tv:443";
const minRetryMs = 1_000;
const maxRetryMs = 30_000;

/**
 * Reads Twitch chat with an anonymous ("justinfan") login: no account, no
 * token, invisible to the channel, and unable to send chat messages at all.
 */
export class TwitchAnonymousChat implements ChatSource {
	readonly name = "twitch-anonymous";

	#channels: string[];
	#ws: WebSocket | undefined;
	#connected = false;
	#shouldReconnect = true;
	#retryMs = minRetryMs;
	#retryTimer: NodeJS.Timeout | undefined;
	#messageListeners: ((m: ChatMessage) => void)[] = [];
	#connectionListeners: ((connected: boolean) => void)[] = [];

	constructor(channels: string[]) {
		this.#channels = channels.map((c) => c.toLowerCase().replace(/^#/, ""));
	}

	async connect(): Promise<void> {
		this.#shouldReconnect = true;
		this.#open();
	}

	async disconnect(): Promise<void> {
		this.#shouldReconnect = false;
		clearTimeout(this.#retryTimer);
		this.#ws?.close();
	}

	isConnected(): boolean {
		return this.#connected;
	}

	onMessage(listener: (message: ChatMessage) => void): void {
		this.#messageListeners.push(listener);
	}

	onConnectionChange(listener: (connected: boolean) => void): void {
		this.#connectionListeners.push(listener);
	}

	#open() {
		const ws = new WebSocket(ircUrl);
		this.#ws = ws;
		ws.on("open", () => {
			ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
			ws.send("PASS SCHMOOPIIE");
			ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
			ws.send(`JOIN ${this.#channels.map((c) => `#${c}`).join(",")}`);
		});
		ws.on("message", (raw) => {
			for (const line of raw.toString().split("\r\n")) {
				if (line) this.#handle(parseIrc(line), ws);
			}
		});
		ws.on("close", () => {
			if (this.#ws !== ws) return;
			this.#setConnected(false);
			if (this.#shouldReconnect) {
				this.#retryTimer = setTimeout(() => this.#open(), this.#retryMs);
				this.#retryMs = Math.min(this.#retryMs * 2, maxRetryMs);
			}
		});
		ws.on("error", (err) => console.log(`[Chat] ${err.message}`));
	}

	#handle(msg: IrcMessage, ws: WebSocket) {
		switch (msg.command) {
			case "PING":
				ws.send(`PONG :${msg.params.at(-1) ?? ""}`);
				break;
			case "001":
				this.#retryMs = minRetryMs;
				this.#setConnected(true);
				break;
			case "RECONNECT":
				// Twitch asks clients to reconnect before server maintenance.
				ws.close();
				break;
			case "PRIVMSG": {
				const message: ChatMessage = {
					channel: (msg.params[0] ?? "").replace(/^#/, "").toLowerCase(),
					login: (msg.prefix?.split("!")[0] ?? "").toLowerCase(),
					text: (msg.params[1] ?? "").trim(),
					timestamp: Number(msg.tags["tmi-sent-ts"]) || Date.now(),
				};
				this.#messageListeners.forEach((l) => l(message));
				break;
			}
		}
	}

	#setConnected(connected: boolean) {
		if (this.#connected === connected) return;
		this.#connected = connected;
		console.log(
			connected
				? `[Chat] Reading ${this.#channels.map((c) => `#${c}`).join(", ")} (anonymous)`
				: "[Chat] Disconnected",
		);
		this.#connectionListeners.forEach((l) => l(connected));
	}
}

interface IrcMessage {
	tags: Record<string, string>;
	prefix?: string;
	command: string;
	params: string[];
}

function parseIrc(line: string): IrcMessage {
	let rest = line;
	const tags: Record<string, string> = {};
	if (rest.startsWith("@")) {
		const end = rest.indexOf(" ");
		for (const kv of rest.slice(1, end).split(";")) {
			const eq = kv.indexOf("=");
			tags[eq === -1 ? kv : kv.slice(0, eq)] =
				eq === -1 ? "" : kv.slice(eq + 1);
		}
		rest = rest.slice(end + 1);
	}
	let prefix: string | undefined;
	if (rest.startsWith(":")) {
		const end = rest.indexOf(" ");
		prefix = rest.slice(1, end);
		rest = rest.slice(end + 1);
	}
	const trailing = rest.indexOf(" :");
	const params =
		trailing === -1
			? rest.split(" ").filter(Boolean)
			: [
					...rest.slice(0, trailing).split(" ").filter(Boolean),
					rest.slice(trailing + 2),
				];
	const command = params.shift() ?? "";
	return { tags, prefix, command, params };
}
