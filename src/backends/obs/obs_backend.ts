import { OBSWebSocket, EventSubscription } from "obs-websocket-js";

import * as constants from "@/constants";
import type { BackendStatus, LayoutBackend } from "@/backends/backend";
import { isLoopback } from "@/utils";

export interface OBSConfig {
	url: string;
	// Off by default: phase 1 only ever talks to a local OBS. Turning this on
	// is the deliberate step that lets the service reach a remote instance.
	allowRemote: boolean;
}

const minRetryMs = 250;
const maxRetryMs = 30_000;

export class OBSBackend implements LayoutBackend {
	readonly name = "obs";
	readonly client = new OBSWebSocket();

	#config: OBSConfig;
	#password: string | undefined;
	#connected = false;
	#shouldReconnect = true;
	#retryMs = minRetryMs;
	#retryTimer: NodeJS.Timeout | undefined;
	#versionInfo: Record<string, any> = {};

	constructor(config: OBSConfig) {
		if (!config?.url) {
			throw new Error("OBS config missing 'url'");
		}
		if (!config.allowRemote && !isLoopback(config.url)) {
			throw new Error(
				`Refusing to connect to non-local OBS at ${config.url} (set allowRemote in configs/obs.json)`,
			);
		}
		this.#config = config;
		this.#password = process.env[constants.obsPasswordKey] || undefined;

		this.client.on("Identified", () => {
			this.#connected = true;
			this.#retryMs = minRetryMs;
			console.log(`[OBS] Connected to ${this.#config.url}`);
		});
		this.client.on("ConnectionClosed", (err) => {
			const wasConnected = this.#connected;
			this.#connected = false;
			if (wasConnected) {
				console.log(`[OBS] Connection closed: ${err.message}`);
			}
			this.#scheduleReconnect();
		});
	}

	async connect(): Promise<void> {
		this.#shouldReconnect = true;
		try {
			const { obsWebSocketVersion, negotiatedRpcVersion } =
				await this.client.connect(this.#config.url, this.#password, {
					eventSubscriptions:
						EventSubscription.General |
						EventSubscription.Scenes |
						EventSubscription.SceneItems |
						EventSubscription.Inputs |
						EventSubscription.Transitions,
				});
			const { obsVersion } = await this.client.call("GetVersion");
			this.#versionInfo = {
				obsVersion,
				obsWebSocketVersion,
				negotiatedRpcVersion,
			};
		} catch (err) {
			// ConnectionClosed fires on a failed attempt too and schedules the retry.
			console.log(`[OBS] Connect failed: ${(err as Error).message}`);
		}
	}

	async disconnect(): Promise<void> {
		this.#shouldReconnect = false;
		clearTimeout(this.#retryTimer);
		await this.client.disconnect();
	}

	isConnected(): boolean {
		return this.#connected;
	}

	getStatus(): BackendStatus {
		return {
			backend: this.name,
			connected: this.#connected,
			details: { url: this.#config.url, ...this.#versionInfo },
		};
	}

	#scheduleReconnect() {
		if (!this.#shouldReconnect || this.#retryTimer) return;
		const delay = this.#retryMs;
		this.#retryMs = Math.min(this.#retryMs * 2, maxRetryMs);
		this.#retryTimer = setTimeout(() => {
			this.#retryTimer = undefined;
			void this.connect();
		}, delay);
	}
}
