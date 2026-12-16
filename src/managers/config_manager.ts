import { readFile, readdir } from "fs/promises";
import { join } from "node:path";

import * as constants from "@/constants";

class ConfigManager {
	#configs: Record<string, any>;

	constructor() {
		this.#configs = {};
	}

	async loadAllConfigs(): Promise<void> {
		const configsDir = join(process.cwd(), "configs");
		const files = await readdir(configsDir);
		const jsonFiles = files.filter((f) => f.endsWith(".json"));

		await Promise.all(
			jsonFiles.map(async (file) => {
				const configName = file.replace(/\.json$/, "");
				const raw = await readFile(join(configsDir, file), "utf-8");
				const obj = JSON.parse(raw);
				this.#configs[configName] = obj;
			}),
		);
	}

	getServiceConfig(): any {
		return this.#configs[constants.ServiceConfigKey];
	}

	getOBSConfig(): any {
		return this.#configs[constants.OBSConfigKey];
	}

	getLayoutsConfig(): any {
		return this.#configs[constants.LayoutsConfigKey];
	}

	getCamerasConfig(): any {
		return this.#configs[constants.CamerasConfigKey];
	}

	getTwitchConfig(): any {
		return this.#configs[constants.TwitchConfigKey];
	}
}

export default new ConfigManager();
