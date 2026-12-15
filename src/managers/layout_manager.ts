import * as z from "zod";

import { CamerasConfigSchema } from "@/models/camera";
import { LayoutsConfigSchema } from "@/models/layout";
import type { Camera, Layout, LayoutsConfig } from "@/models";
import ConfigManager from "./config_manager";

/**
 * Owns the static layout and camera definitions. Both are validated once at
 * startup; a bad config stops the service rather than failing mid-request.
 */
class LayoutManager {
	#canvas!: LayoutsConfig["canvas"];
	#layouts: Record<string, Layout> = {};
	#cameras: Record<string, Camera> = {};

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
