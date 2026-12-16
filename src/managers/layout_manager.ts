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
import type { LayoutPlan } from "@/backends/backend";
import * as errors from "@/errors/errors";
import ConfigManager from "./config_manager";
import BackendManager from "./backend_manager";
import OutboundBus from "./outbound_bus";

export class LayoutRequestError extends Error {
	readonly code: number;

	constructor(code: number, error: Error) {
		super(error.message);
		this.code = code;
	}
}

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
		const run = this.#queue.then(async () => {
			await BackendManager.backend.applyLayout(plan);
			const slots = plan.layout.slots.map((slot, i) => ({
				slot: i + 1,
				...(slot.label != undefined && { label: slot.label }),
				x: slot.x,
				y: slot.y,
				width: slot.width,
				height: slot.height,
				camera: cameras[i] ?? null,
			}));
			const updatedAt = Date.now();
			this.#state = {
				layout: name,
				cameras: slots.map((s) => s.camera),
				slots,
				overlay: plan.layout.overlay ?? null,
				updatedAt,
			};
			OutboundBus.broadcast({
				timestamp: updatedAt,
				event: "layout",
				data: this.#state,
			});
			return this.#state;
		});
		// Keep the queue alive past a failed write.
		this.#queue = run.catch(() => undefined);
		return run;
	}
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
