import type { ChatMessage, ChatSource } from "@/chat/chat_source";
import LayoutManager from "@/managers/layout_manager";
import LockoutManager, { isActive } from "@/managers/lockout_manager";
import type { TwitchConfig } from "@/models";

// The chatbot's lock commands and aliases (chatbot src/config/config.js).
// lockptz only locks PTZ, so it's not ours to mirror.
// prettier-ignore
const lockCommands = new Set([
	"lockcam", "lockout", "lock", "camlock",
	"lockbothcam", "lockboth", "lockall", "lockb", "lc",
]);

// How long after a lock command its reply is expected. The duration in the
// command is attached to cameras that newly appear in that reply.
const replyWindowMs = 15_000;

/**
 * Mirrors the chatbot's camera lockouts into the lock store while both run
 * in parallel. Migration only: removed once the chatbot is an API client.
 *
 * The source of truth is the chatbot's own "Locked Cams: ..." reply, which it
 * posts after every lock, unlock and !listlocked. It is the full list, so it
 * replaces the store's chatbot locks outright; that way the chatbot's
 * permission rules and name aliases never have to be reimplemented here.
 * Durations aren't in the list, so they're taken from the lock command that
 * prompted it.
 *
 * Until the list has been seen since connecting to chat (and again after a
 * disconnect) the chatbot source is unsynced. With requireSyncBeforeWrites
 * the store then refuses writes; without it, which is the default until we
 * can post !listlocked ourselves, cameras are assumed unlocked meanwhile.
 */
export class ChatbotLockoutMirror {
	#config: TwitchConfig;
	#synced = false;
	#connected = false;
	#pending = new Map<string, { duration: number; at: number }>();

	constructor(config: TwitchConfig) {
		this.#config = config;
		this.#report();
	}

	attach(chat: ChatSource) {
		chat.onMessage((m) => this.handleMessage(m));
		chat.onConnectionChange((connected) => {
			this.#connected = connected;
			if (!connected && this.#synced) {
				this.#synced = false;
				console.log(
					"[Lockouts] Chat disconnected; chatbot locks unknown until the next lock list",
				);
			}
			this.#report();
		});
	}

	handleMessage(m: ChatMessage) {
		if (m.login === this.#config.chatbotLogin.toLowerCase()) {
			const list = m.text.match(/^Locked Cams:(.*)$/);
			if (list) return this.#applyList(m, parseLockList(list[1]));
			const removed = m.text.match(/^Removed and Locked Cams:(.*)$/);
			if (removed) return this.#addPermanent(m, removed[1]);
			return;
		}
		const [first, ...args] = m.text.split(" ");
		if (!first?.startsWith(this.#config.commandPrefix)) return;
		const command = first
			.slice(this.#config.commandPrefix.length)
			.toLowerCase();
		if (!lockCommands.has(command)) return;
		// As in the chatbot, the last time-looking argument wins; default 0.
		let duration = 0;
		for (const arg of args) {
			const seconds = timestampToSeconds(arg);
			if (seconds != null && seconds >= 0) duration = seconds;
		}
		this.#pending.set(m.channel, { duration, at: m.timestamp });
	}

	#applyList(m: ChatMessage, listed: Map<string, boolean>) {
		const pending = this.#pending.get(m.channel);
		const fresh =
			pending && m.timestamp - pending.at <= replyWindowMs
				? pending
				: undefined;
		this.#pending.delete(m.channel);

		LockoutManager.replaceFromSource(
			"chatbot",
			[...listed].map(([name, superUser]) => ({
				camera: toCameraId(name),
				superUser,
				at: m.timestamp,
				duration: fresh?.duration ?? 0,
			})),
			// Keep what we know, unless a lock command just ran and our record
			// had expired: then assume it was locked again (the safe reading).
			(existing) => !(fresh && !isActive(existing, m.timestamp)),
		);
		if (!this.#synced) {
			this.#synced = true;
			console.log(
				`[Lockouts] Chatbot locks synced from #${m.channel}: ${[...listed.keys()].join(", ") || "none"}`,
			);
			this.#report();
		}
	}

	// "Removed and Locked Cams: a, b" from !removecam: permanent locks, and no
	// full list follows.
	#addPermanent(m: ChatMessage, names: string) {
		for (const camera of names
			.split(",")
			.map((n) => n.trim())
			.filter(Boolean)) {
			LockoutManager.lock("chatbot", {
				camera: toCameraId(camera),
				duration: 0,
				at: m.timestamp,
			});
		}
	}

	#report() {
		LockoutManager.setSourceStatus("chatbot", {
			synced: this.#synced,
			connected: this.#connected,
			required: this.#config.requireSyncBeforeWrites,
		});
	}
}

// Chatbot names map to our IDs (cameras.json "chatbot"). A name we don't know
// is kept as-is: it can't match a camera we'd show, but stays visible.
function toCameraId(name: string): string {
	return LayoutManager.cameraForChatbotName(name) ?? name;
}

// "pasture(cam), wolf(cam[S]|ptz[S]), fox(ptz), " -> camera-locked names.
function parseLockList(text: string): Map<string, boolean> {
	const locks = new Map<string, boolean>();
	for (const [, name, kinds] of text.matchAll(/([^\s,()]+)\(([^)]*)\)/g)) {
		const cam = kinds.split("|").find((k) => k.startsWith("cam"));
		if (cam) locks.set(name, cam.includes("[S]"));
	}
	return locks;
}

// Port of the chatbot's helper.formatTimestampToSeconds, quirks included: a
// bare number is not a duration, "1h30m" is 5400.
function timestampToSeconds(ts: string): number | null {
	const match = ts.match(
		/^\W*[0-9]+(hours|hour|hr|h)?\W*[0-9]*(minutes|minute|mins|min|m)?\W*[0-9]*(seconds|second|sec|s)?/g,
	);
	if (match?.toString() !== ts) return null;
	let seconds: number | null = null;
	for (const m of ts.matchAll(/([0-9]+)[h|m|s]/gi)) {
		const unit = m[0].toLowerCase();
		const value = Number(m[1]);
		seconds =
			(seconds ?? 0) +
			(unit.includes("h")
				? value * 3600
				: unit.includes("m")
					? value * 60
					: value);
	}
	return seconds;
}
