import type { LayoutBackend } from "@/backends/backend";
import { OBSBackend } from "@/backends/obs/obs_backend";
import ConfigManager from "./config_manager";

// Backend implementations by the name used in configs/service.json -> backend.
const backendFactories: Record<string, () => LayoutBackend> = {
	obs: () => new OBSBackend(ConfigManager.getOBSConfig()),
};

class BackendManager {
	#backend: LayoutBackend | undefined;

	async initialize(name: string): Promise<void> {
		const factory = backendFactories[name];
		if (!factory) {
			throw new Error(`Unknown layout backend '${name}'`);
		}
		this.#backend = factory();
	}

	async connect(): Promise<void> {
		await this.backend.connect();
	}

	get backend(): LayoutBackend {
		if (!this.#backend) {
			throw new Error("Layout backend not initialized");
		}
		return this.#backend;
	}
}

export default new BackendManager();
