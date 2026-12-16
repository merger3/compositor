import * as constants from "@/constants";
import { ErrorCode } from "@/errors/error_codes";
import * as errors from "@/errors/errors";
import { LayoutRequestError } from "@/errors/errors";
import OutboundBus from "@/managers/outbound_bus";
import type {
	CameraLock,
	LockSource,
	LockoutState,
	SourceStatus,
} from "@/models";

export type Lock = Omit<CameraLock, "active">;

export interface LockInput {
	camera: string;
	// Seconds; 0 means permanent.
	duration: number;
	// When the lock started; defaults to now.
	at?: number;
	superUser?: boolean;
	lockedBy?: string;
}

/**
 * The camera lock store. It doesn't care where a lock came from: today the
 * chatbot mirror writes "chatbot" locks; when the API gains lock endpoints
 * they write "api" locks through lock()/unlock() here. Every layout change is
 * checked against all active locks whatever their source.
 *
 * External sources (the chatbot) register a sync status. While any of them
 * isn't synced, a lock could exist that we haven't seen, so writes are
 * refused.
 */
class LockoutManager {
	#locks = new Map<string, Lock>();
	#sources = new Map<Exclude<LockSource, "api">, SourceStatus>();
	#allowUnsynced = false;
	#updatedAt: number | null = null;

	initialize() {
		this.#allowUnsynced =
			process.env[constants.lockoutsUntilSyncedKey] === "allow";
		if (this.#allowUnsynced) {
			console.log(
				`[Lockouts] ${constants.lockoutsUntilSyncedKey}=allow: layout changes are allowed before external lock sources are synced. Dev only.`,
			);
		}
	}

	getState(now = Date.now()): LockoutState {
		return {
			synced: this.isSynced(),
			sources: Object.fromEntries(this.#sources),
			locks: [...this.#locks.values()].map((l) => ({
				...l,
				active: isActive(l, now),
			})),
			updatedAt: this.#updatedAt,
		};
	}

	isSynced(): boolean {
		return [...this.#sources.values()].every((s) => s.synced);
	}

	isLocked(camera: string, now = Date.now()): boolean {
		const lock = this.#locks.get(camera);
		return lock != undefined && isActive(lock, now);
	}

	getLock(camera: string): Lock | undefined {
		return this.#locks.get(camera);
	}

	// Locks a camera. An existing active lock is kept as is (as in the
	// chatbot); an expired one is replaced. Returns whether anything changed.
	lock(source: LockSource, input: LockInput): boolean {
		const existing = this.#locks.get(input.camera);
		const at = input.at ?? Date.now();
		if (existing && isActive(existing, at)) return false;
		this.#locks.set(input.camera, newLock(source, input, at));
		this.#broadcast();
		return true;
	}

	unlock(camera: string): boolean {
		const removed = this.#locks.delete(camera);
		if (removed) this.#broadcast();
		return removed;
	}

	/**
	 * Replaces every lock owned by `source` with `locks`, for sources that
	 * report their full list (the chatbot). Locks from other sources are kept.
	 * `keep` decides, per camera already held, whether the existing record
	 * stays (true) or the incoming one replaces it.
	 */
	replaceFromSource(
		source: Exclude<LockSource, "api">,
		locks: LockInput[],
		keep: (existing: Lock) => boolean = () => true,
	) {
		const next = new Map(
			[...this.#locks].filter(([, l]) => l.source !== source),
		);
		for (const input of locks) {
			const existing = this.#locks.get(input.camera);
			if (existing && existing.source === source && keep(existing)) {
				next.set(input.camera, {
					...existing,
					superUser: input.superUser ?? existing.superUser,
				});
			} else if (!next.has(input.camera)) {
				next.set(input.camera, newLock(source, input, input.at ?? Date.now()));
			}
		}
		const changed =
			JSON.stringify([...this.#locks]) !== JSON.stringify([...next]);
		this.#locks = next;
		if (changed) this.#broadcast();
	}

	setSourceStatus(source: Exclude<LockSource, "api">, status: SourceStatus) {
		const prev = this.#sources.get(source);
		if (
			prev?.synced === status.synced &&
			prev?.connected === status.connected
		) {
			return;
		}
		this.#sources.set(source, status);
		this.#broadcast();
	}

	/**
	 * Throws if going from `current` to `next` (cameras by slot) breaks a lock.
	 * Same rule as the chatbot: a locked camera can't be added to the screen,
	 * and a locked camera on screen can't be removed or moved to another slot
	 * (unless it ends up the only camera shown).
	 */
	check(current: (string | null)[], next: (string | null)[], now = Date.now()) {
		if (!this.isSynced() && !this.#allowUnsynced) {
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

	#broadcast() {
		this.#updatedAt = Date.now();
		OutboundBus.broadcast({
			timestamp: this.#updatedAt,
			event: "lockouts",
			data: this.getState(),
		});
	}
}

export function isActive(lock: Lock, now: number): boolean {
	return lock.expiresAt == null || now < lock.expiresAt;
}

function newLock(source: LockSource, input: LockInput, at: number): Lock {
	return {
		camera: input.camera,
		source,
		...(input.lockedBy != undefined && { lockedBy: input.lockedBy }),
		superUser: input.superUser ?? false,
		lockedAt: at,
		duration: input.duration,
		expiresAt: input.duration === 0 ? null : at + input.duration * 1000,
	};
}

export default new LockoutManager();
