import * as z from "zod";

import { ErrorCode } from "@/errors/error_codes";
import { CamerasConfigSchema } from "@/models/camera";
import { LayoutsConfigSchema } from "@/models/layout";
import {
	emptyLayoutState,
	type Camera,
	type Layout,
	type LayoutsConfig,
	type LayoutState,
} from "@/models";
import type { LayoutPlan, ObservedLayout } from "@/backends/backend";
import type { SlotState } from "@/models";
import * as errors from "@/errors/errors";
import ConfigManager from "./config_manager";
import BackendManager from "./backend_manager";
import OutboundBus from "./outbound_bus";

export { LayoutRequestError } from "@/errors/errors";
import { LayoutRequestError } from "@/errors/errors";
import LockoutManager from "@/managers/lockout_manager";
import Announcer from "@/chat/announcer";

/**
 * Owns the layout and camera definitions (validated once at startup, so a bad
 * config stops the service rather than failing mid-request) and the current
 * layout state. All layout changes go through apply().
 */
class LayoutManager {
	#canvas!: LayoutsConfig["canvas"];
	#layouts: Record<string, Layout> = {};
	#cameras: Record<string, Camera> = {};
	#state: LayoutState = emptyLayoutState;
	// Layout writes run one at a time so two requests never interleave their
	// backend calls and leave a mix of both on screen.
	#queue: Promise<unknown> = Promise.resolve();
	#cameraBySource = new Map<string, string>();
	#cameraByChatbotName = new Map<string, string>();
	#warnedSources = new Set<string>();

	initialize() {
		const layouts = parseConfig(
			"layouts.json",
			LayoutsConfigSchema,
			ConfigManager.getLayoutsConfig(),
		);
		const cameras = parseConfig(
			"cameras.json",
			CamerasConfigSchema,
			ConfigManager.getCamerasConfig(),
		);
		this.#canvas = layouts.canvas;
		this.#layouts = layouts.layouts;
		this.#cameras = cameras.cameras;
		this.#cameraBySource = new Map(
			Object.entries(this.#cameras).map(([id, c]) => [c.obs.source, id]),
		);
		this.#cameraByChatbotName = new Map(
			Object.entries(this.#cameras).map(([id, c]) => [c.chatbot ?? id, id]),
		);
	}

	// Our camera ID for a chatbot camera name, if we know the camera.
	cameraForChatbotName(name: string): string | undefined {
		return this.#cameraByChatbotName.get(name);
	}

	/**
	 * Keeps state in step with the backend: whenever it reports a change, read
	 * what is shown and adopt it. Runs on the same queue as apply(), so it never
	 * observes a half-applied layout, and changes we made ourselves produce no
	 * second event because the observed state equals what we already hold.
	 */
	startSync() {
		BackendManager.backend.onChange(() => {
			this.#enqueue(() => this.#sync()).catch((err) =>
				console.log(`[Layout] Sync failed: ${(err as Error).message}`),
			);
		});
	}

	get canvas() {
		return this.#canvas;
	}

	getLayout(name: string): Layout | undefined {
		return this.#layouts[name];
	}

	getLayoutNames(): string[] {
		return Object.keys(this.#layouts);
	}

	getCamera(id: string): Camera | undefined {
		return this.#cameras[id];
	}

	getCameraIds(): string[] {
		return Object.keys(this.#cameras);
	}

	getState(): LayoutState {
		return this.#state;
	}

	/**
	 * Checks a request against config and turns it into a backend plan.
	 * Throws LayoutRequestError for anything the caller got wrong.
	 */
	plan(name: string, cameras: (string | null)[]): LayoutPlan {
		const layout = this.#layouts[name];
		if (!layout) {
			throw new LayoutRequestError(
				ErrorCode.UnknownLayoutCode,
				errors.ErrUnknownLayout(name),
			);
		}
		if (cameras.length > layout.slots.length) {
			throw new LayoutRequestError(
				ErrorCode.InvalidLayoutRequestCode,
				errors.ErrTooManyCameras(name, layout.slots.length, cameras.length),
			);
		}
		const ids = cameras.filter((c): c is string => c != null);
		const unknown = ids.filter((id) => !this.#cameras[id]);
		if (unknown.length > 0) {
			throw new LayoutRequestError(
				ErrorCode.UnknownCameraCode,
				errors.ErrUnknownCameras(unknown),
			);
		}
		const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
		if (duplicates.length > 0) {
			throw new LayoutRequestError(
				ErrorCode.InvalidLayoutRequestCode,
				errors.ErrDuplicateCameras([...new Set(duplicates)]),
			);
		}

		return {
			name,
			layout,
			canvas: this.#canvas,
			placements: cameras.flatMap((cameraId, slotIndex) =>
				cameraId == null
					? []
					: [
							{
								slotIndex,
								slot: layout.slots[slotIndex],
								cameraId,
								camera: this.#cameras[cameraId],
							},
						],
			),
		};
	}

	async apply(name: string, cameras: (string | null)[]): Promise<LayoutState> {
		const plan = this.plan(name, cameras);
		return this.#enqueue(async () => {
			const before = this.#state;
			const state = await this.#applyPlan(plan, cameras);
			this.#announce(
				before,
				`Layout ${name}: ${state.cameras.map((c) => c ?? "-").join(", ")}`,
			);
			return state;
		});
	}

	/**
	 * Swaps the cameras in two slots (1-based) of the active layout. An empty
	 * slot swaps like any other, so this also moves a camera into a gap.
	 * Resolved against the state at the moment it runs, after any queued
	 * writes, so back-to-back swaps compose correctly.
	 */
	async swap(target: number, destination: number): Promise<LayoutState> {
		return this.#enqueue(async () => {
			const { name, cameras } = this.#activeLayout();
			this.#checkSlots(name, target, destination);
			if (target === destination) {
				return this.#state;
			}
			const next = [...cameras];
			[next[target - 1], next[destination - 1]] = [
				next[destination - 1],
				next[target - 1],
			];
			const before = this.#state;
			const state = await this.#applyPlan(this.plan(name, next), next);
			this.#announce(
				before,
				`Swapped slots ${target} and ${destination} (${cameras[target - 1] ?? "empty"} <-> ${cameras[destination - 1] ?? "empty"})`,
			);
			return state;
		});
	}

	/**
	 * Puts a camera into a slot (1-based) of the active layout, taking off
	 * whatever was there; null empties the slot.
	 */
	async setSlot(slot: number, camera: string | null): Promise<LayoutState> {
		return this.#enqueue(async () => {
			const { name, cameras } = this.#activeLayout();
			this.#checkSlots(name, slot);
			const before = this.#state;
			const state = await this.#putInSlot(name, cameras, slot - 1, camera);
			const was = cameras[slot - 1];
			this.#announce(
				before,
				camera == null
					? `Slot ${slot} emptied (was ${was})`
					: `Slot ${slot}: ${camera}${was ? ` (was ${was})` : ""}`,
			);
			return state;
		});
	}

	/**
	 * Takes the target camera off screen and puts another in its slot. The
	 * slot is resolved when this runs, so it is right even if the layout
	 * changed since the caller last looked.
	 */
	async replace(target: string, camera: string): Promise<LayoutState> {
		return this.#enqueue(async () => {
			const { name, cameras } = this.#activeLayout();
			const index = cameras.indexOf(target);
			if (index === -1) {
				throw new LayoutRequestError(
					ErrorCode.CameraNotShownCode,
					errors.ErrCameraNotShown(target),
				);
			}
			const before = this.#state;
			const state = await this.#putInSlot(name, cameras, index, camera);
			this.#announce(
				before,
				`Replaced ${target} with ${camera} (slot ${index + 1})`,
			);
			return state;
		});
	}

	// Shared by setSlot and replace. Must run on the queue.
	async #putInSlot(
		name: string,
		cameras: (string | null)[],
		index: number,
		camera: string | null,
	): Promise<LayoutState> {
		if (cameras[index] === camera) {
			return this.#state;
		}
		if (camera != null) {
			if (!this.#cameras[camera]) {
				throw new LayoutRequestError(
					ErrorCode.UnknownCameraCode,
					errors.ErrUnknownCameras([camera]),
				);
			}
			// Never move a camera silently; that's what swap is for.
			const shownAt = cameras.indexOf(camera);
			if (shownAt !== -1) {
				throw new LayoutRequestError(
					ErrorCode.CameraAlreadyShownCode,
					errors.ErrCameraAlreadyShown(camera, shownAt + 1),
				);
			}
		}
		const next = [...cameras];
		next[index] = camera;
		return this.#applyPlan(this.plan(name, next), next);
	}

	// Tells chat about a change made through the API, so operators see it the
	// way they'd see a chatbot command. Nothing if the state didn't change.
	#announce(before: LayoutState, text: string) {
		if (this.#state !== before) Announcer.announce(`[compositor] ${text}`);
	}

	// The configured layout currently shown, or a 409-style error if none is.
	#activeLayout(): { name: string; cameras: (string | null)[] } {
		const { layout: name, cameras } = this.#state;
		if (name == null) {
			throw new LayoutRequestError(
				ErrorCode.NoActiveLayoutCode,
				errors.ErrNoActiveLayout,
			);
		}
		return { name, cameras };
	}

	#checkSlots(name: string, ...slots: number[]) {
		const slotCount = this.#layouts[name].slots.length;
		const outOfRange = slots.filter((slot) => slot < 1 || slot > slotCount);
		if (outOfRange.length > 0) {
			throw new LayoutRequestError(
				ErrorCode.SlotOutOfRangeCode,
				errors.ErrSlotOutOfRange(name, slotCount, outOfRange),
			);
		}
	}

	// Must run on the queue.
	async #applyPlan(
		plan: LayoutPlan,
		cameras: (string | null)[],
	): Promise<LayoutState> {
		// Checked here, on the queue, against what is shown at this moment.
		LockoutManager.check(this.#state.cameras, cameras);
		const result = await BackendManager.backend.applyLayout(plan);
		const slots = plan.layout.slots.map((slot, i) => ({
			slot: i + 1,
			...(slot.label != undefined && { label: slot.label }),
			x: slot.x,
			y: slot.y,
			width: slot.width,
			height: slot.height,
			camera: cameras[i] ?? null,
		}));
		this.#setState({
			scene: result.scene ?? this.#state.scene,
			layout: plan.name,
			cameras: slots.map((s) => s.camera),
			slots,
			overlay: plan.layout.overlay ?? null,
		});
		return this.#state;
	}

	async #sync() {
		const observed = await BackendManager.backend.observe();
		this.#setState(this.#interpret(observed));
	}

	// Turns what the backend shows into our state shape, naming the configured
	// layout it matches if there is one.
	#interpret(o: ObservedLayout): Omit<LayoutState, "updatedAt"> {
		const items = o.items.flatMap((item) => {
			const camera = this.#cameraBySource.get(item.source);
			if (camera) return [{ ...item, camera }];
			if (!this.#warnedSources.has(item.source)) {
				this.#warnedSources.add(item.source);
				console.log(
					`[Layout] Ignoring unknown visible source '${item.source}'`,
				);
			}
			return [];
		});

		const candidates = Object.entries(this.#layouts).flatMap(
			([name, layout]) => {
				const assignment = assignToSlots(layout, items);
				return assignment ? [{ name, layout, assignment }] : [];
			},
		);
		// Several layouts can fit (a lone fullscreen camera fits 1box and every
		// PiP layout). Prefer the one we already believe is up, then the one
		// the overlay says, then the smallest.
		const match =
			candidates.find((c) => c.name === this.#state.layout) ??
			candidates.find(
				(c) => o.overlay != null && c.layout.overlay === o.overlay,
			) ??
			[...candidates].sort(
				(a, b) => a.layout.slots.length - b.layout.slots.length,
			)[0];

		let slots: SlotState[];
		if (match) {
			slots = match.layout.slots.map((slot, i) => ({
				slot: i + 1,
				...(slot.label != undefined && { label: slot.label }),
				x: slot.x,
				y: slot.y,
				width: slot.width,
				height: slot.height,
				camera: match.assignment[i] ?? null,
			}));
		} else {
			// Not a configured layout: describe what is there, bottom to top.
			slots = items.map((item, i) => ({
				slot: i + 1,
				x: Math.round(item.x),
				y: Math.round(item.y),
				width: Math.round(item.width),
				height: Math.round(item.height),
				camera: item.camera,
			}));
		}
		return {
			scene: o.scene,
			layout: match?.name ?? null,
			cameras: slots.map((s) => s.camera),
			slots,
			overlay: match ? (match.layout.overlay ?? null) : o.overlay,
		};
	}

	// Stores and broadcasts a state, unless nothing a client can see changed.
	#setState(next: Omit<LayoutState, "updatedAt">) {
		const { updatedAt: _, ...current } = this.#state;
		if (JSON.stringify(current) === JSON.stringify(next)) return;
		const updatedAt = Date.now();
		this.#state = { ...next, updatedAt };
		OutboundBus.broadcast({
			timestamp: updatedAt,
			event: "layout",
			data: this.#state,
		});
	}

	#enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(task);
		// Keep the queue alive past a failed task.
		this.#queue = run.catch(() => undefined);
		return run;
	}
}

// Positions from OBS come back as floats (e.g. scale 0.66666 * 1920).
const slotTolerancePx = 2;

/**
 * Puts each visible camera into the slot it occupies. Returns camera IDs by
 * slot index, or undefined if any camera fits no free slot of this layout.
 */
function assignToSlots(
	layout: Layout,
	items: {
		camera: string;
		x: number;
		y: number;
		width: number;
		height: number;
	}[],
): (string | null)[] | undefined {
	const assignment: (string | null)[] = layout.slots.map(() => null);
	for (const item of items) {
		const i = layout.slots.findIndex(
			(slot, i) =>
				assignment[i] == null &&
				Math.abs(slot.x - item.x) <= slotTolerancePx &&
				Math.abs(slot.y - item.y) <= slotTolerancePx &&
				Math.abs(slot.width - item.width) <= slotTolerancePx &&
				Math.abs(slot.height - item.height) <= slotTolerancePx,
		);
		if (i === -1) return undefined;
		assignment[i] = item.camera;
	}
	return assignment;
}

function parseConfig<T extends z.ZodType>(
	file: string,
	schema: T,
	raw: unknown,
): z.infer<T> {
	if (raw === undefined) {
		throw new Error(`configs/${file} not found`);
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		throw new Error(
			`Invalid configs/${file}:\n${z.prettifyError(result.error)}`,
		);
	}
	return result.data;
}

export default new LayoutManager();
