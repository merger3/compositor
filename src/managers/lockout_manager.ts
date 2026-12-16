import { prettifyError } from "zod";

import * as constants from "@/constants";
import type { ChatMessage, ChatSource } from "@/chat/chat_source";
import { ErrorCode } from "@/errors/error_codes";
import * as errors from "@/errors/errors";
import { LayoutRequestError } from "@/errors/errors";
import OutboundBus from "@/managers/outbound_bus";
import {
	TwitchConfigSchema,
	type CameraLock,
	type LockoutState,
	type TwitchConfig,
} from "@/models";

// The chatbot's lock commands and aliases (chatbot src/config/config.js).
// lockptz only locks PTZ, so it's not ours to mirror.
const lockCommands = new Set([
	"lockcam",
	"lockout",
	"lock",
	"camlock",
	"lockbothcam",
	"lockboth",
	"lockall",
	"lockb",
	"lc",
]);

// How long after a lock command its reply is expected. The duration in the
// command is attached to cameras that newly appear in that reply.
const replyWindowMs = 15_000;

type Lock = Omit<CameraLock, "active">;

/**
 * Mirrors the chatbot's camera lockouts while both run in parallel.
 *
 * The source of truth is the chatbot's own "Locked Cams: ..." reply, which it
 * posts after every lock, unlock and !listlocked. It is the full list, so it
 * replaces ours outright; that way the chatbot's permission rules and name
 * aliases never have to be reimplemented here. Durations aren't in the list,
 * so they're taken from the lock command that prompted it.
 *
 * Until the list has been seen since connecting to chat, the state is
 * unknown and writes are refused: a lock could exist that we haven't seen.
 * The same goes after a chat disconnect, since a lock could happen meanwhile.
 */
class LockoutManager {
	#config!: TwitchConfig;
	#chat: ChatSource | undefined;
	#locks = new Map<string, Lock>();
	#synced = false;
	#allowUnsynced = false;
	#updatedAt: number | null = null;
	#pending = new Map<string, { duration: number; at: number }>();

	initialize(raw: unknown) {
		if (raw === undefined) throw new Error("configs/twitch.json not found");
		const parsed = TwitchConfigSchema.safeParse(raw);
		if (!parsed.success) {
			throw new Error(
				`Invalid configs/twitch.json:\n${prettifyError(parsed.error)}`,
			);
		}
		this.#config = parsed.data;
		this.#allowUnsynced =
			process.env[constants.lockoutsUntilSyncedKey] === "allow";
		if (this.#allowUnsynced) {
			console.log(
				`[Lockouts] ${constants.lockoutsUntilSyncedKey}=allow: layout changes are allowed before the chatbot's lock list is seen. Dev only.`,
			);
		}
	}

	get config(): TwitchConfig {
		return this.#config;
	}

	attach(chat: ChatSource) {
		this.#chat = chat;
		chat.onMessage((m) => this.handleMessage(m));
		chat.onConnectionChange((connected) => {
			if (!connected && this.#synced) {
				this.#synced = false;
				console.log(
					"[Lockouts] Chat disconnected; lock state unknown until the next lock list",
				);
			}
			this.#broadcast();
		});
	}

	getState(now = Date.now()): LockoutState {
		return {
			synced: this.#synced,
			chatConnected: this.#chat?.isConnected() ?? false,
			locks: [...this.#locks.values()].map((l) => ({
				...l,
				active: isActive(l, now),
			})),
			updatedAt: this.#updatedAt,
		};
	}

	isLocked(camera: string, now = Date.now()): boolean {
		const lock = this.#locks.get(camera);
		return lock != undefined && isActive(lock, now);
	}

	/**
	 * Throws if going from `current` to `next` (cameras by slot) breaks a lock.
	 * Same rule as the chatbot: a locked camera can't be added to the screen,
	 * and a locked camera on screen can't be removed or moved to another slot
	 * (unless it ends up the only camera shown).
	 */
	check(current: (string | null)[], next: (string | null)[], now = Date.now()) {
		if (!this.#synced && !this.#allowUnsynced) {
			throw new LayoutRequestError(
				ErrorCode.LockoutsUnknownCode,
				errors.ErrLockoutsUnknown,
			);
		}
		const shown = next.filter((c) => c != null).length;
		const blocked = new Set<string>();
		current.forEach((camera, i) => {
			if (camera == null || !this.isLocked(camera, now)) return;
			const at = next.indexOf(camera);
			if (at === -1 || (shown > 1 && at !== i)) blocked.add(camera);
		});
		for (const camera of next) {
			if (
				camera != null &&
				this.isLocked(camera, now) &&
				!current.includes(camera)
			) {
				blocked.add(camera);
			}
		}
		if (blocked.size > 0) {
			throw new LayoutRequestError(
				ErrorCode.CameraLockedCode,
				errors.ErrCamerasLocked([...blocked]),
			);
		}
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

		const next = new Map<string, Lock>();
		for (const [camera, superUser] of listed) {
			const existing = this.#locks.get(camera);
			// Keep what we know, unless a lock command just ran and our record
			// had expired: then assume it was locked again (the safe reading).
			if (existing && !(fresh && !isActive(existing, m.timestamp))) {
				next.set(camera, { ...existing, superUser });
			} else {
				next.set(
					camera,
					newLock(camera, superUser, m.timestamp, fresh?.duration ?? 0),
				);
			}
		}
		const wasSynced = this.#synced;
		const changed =
			JSON.stringify([...this.#locks]) !== JSON.stringify([...next]);
		this.#locks = next;
		this.#synced = true;
		if (!wasSynced)
			console.log(
				`[Lockouts] Synced from #${m.channel}: ${[...next.keys()].join(", ") || "none"}`,
			);
		if (changed || !wasSynced) this.#broadcast();
	}

	// "Removed and Locked Cams: a, b" from !removecam: permanent locks, and no
	// full list follows.
	#addPermanent(m: ChatMessage, names: string) {
		let changed = false;
		for (const camera of names
			.split(",")
			.map((n) => n.trim())
			.filter(Boolean)) {
			if (this.#locks.has(camera)) continue;
			this.#locks.set(camera, newLock(camera, false, m.timestamp, 0));
			changed = true;
		}
		if (changed) this.#broadcast();
	}

	#broadcast() {
		this.#updatedAt = Date.now();
		OutboundBus.broadcast({
			timestamp: this.#updatedAt,
			event: "lockouts",
			data: this.getState(),
		});
	}
}

function newLock(
	camera: string,
	superUser: boolean,
	at: number,
	duration: number,
): Lock {
	return {
		camera,
		superUser,
		lockedAt: at,
		duration,
		expiresAt: duration === 0 ? null : at + duration * 1000,
	};
}

function isActive(lock: Lock, now: number): boolean {
	return lock.expiresAt == null || now < lock.expiresAt;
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
	for (const [unit, value] of [...ts.matchAll(/([0-9]+)[h|m|s]/gi)].map(
		(m) => [m[0], Number(m[1])] as const,
	)) {
		const u = unit.toLowerCase();
		seconds =
			(seconds ?? 0) +
			(u.includes("h") ? value * 3600 : u.includes("m") ? value * 60 : value);
	}
	return seconds;
}

export default new LockoutManager();
