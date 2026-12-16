import {
	OBSWebSocket,
	EventSubscription,
	type RequestBatchRequest,
} from "obs-websocket-js";

import * as constants from "@/constants";
import type {
	ApplyResult,
	BackendStatus,
	LayoutBackend,
	LayoutPlan,
	ObservedItem,
	ObservedLayout,
} from "@/backends/backend";
import * as errors from "@/errors/errors";
import { isLoopback } from "@/utils";

export interface OBSConfig {
	url: string;
	// Off by default: phase 1 only ever talks to a local OBS. Turning this on
	// is the deliberate step that lets the service reach a remote instance.
	allowRemote: boolean;
	layout: {
		// Scenes that hold every camera source; each gets the same layout.
		scenes: string[];
		// Switched to after a layout is applied, as the chatbot does. Optional.
		programScene?: string;
		// Scene items whose source starts with this are treated as cameras and
		// hidden unless placed, even if they are not in cameras.json.
		cameraSourcePrefix?: string;
		// Browser source showing the alveus.gg overlay; its URL gets
		// ?layout=<layout.overlay> on each change. Optional.
		overlay?: { input: string; baseUrl: string; params?: string };
	};
}

// OBS_ALIGN_TOP | OBS_ALIGN_LEFT: position is the item's top-left corner.
const alignTopLeft = 5;

// OBS emits a burst of events per change (one per item, and transform events
// fire continuously while someone drags in the UI); settle before reporting.
const changeDebounceMs = 150;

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
	#changeListeners: (() => void)[] = [];
	#changeTimer: NodeJS.Timeout | undefined;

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
			// Anything may have changed while we were away.
			this.#notifyChange();
		});

		const layoutScene = config.layout?.scenes?.[0];
		const inLayoutScene = (e: { sceneName?: string }) => {
			if (e.sceneName === layoutScene) this.#notifyChange();
		};
		this.client.on("CurrentProgramSceneChanged", () => this.#notifyChange());
		this.client.on("CurrentSceneCollectionChanged", () => this.#notifyChange());
		this.client.on("SceneNameChanged", () => this.#notifyChange());
		this.client.on("SceneItemEnableStateChanged", inLayoutScene);
		this.client.on("SceneItemTransformChanged", inLayoutScene);
		this.client.on("SceneItemCreated", inLayoutScene);
		this.client.on("SceneItemRemoved", inLayoutScene);
		this.client.on("SceneItemListReindexed", inLayoutScene);
		this.client.on("InputSettingsChanged", (e) => {
			if (e.inputName === config.layout?.overlay?.input) this.#notifyChange();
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
						EventSubscription.Transitions |
						// High-volume event, opt-in only.
						EventSubscription.SceneItemTransformChanged,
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

	onChange(listener: () => void): void {
		this.#changeListeners.push(listener);
	}

	async observe(): Promise<ObservedLayout> {
		if (!this.#connected) {
			throw errors.ErrBackendUnavailable;
		}
		const cfg = this.#config.layout;
		const [{ currentProgramSceneName }, { sceneItems }, overlay] =
			await Promise.all([
				this.client.call("GetCurrentProgramScene"),
				this.client.call("GetSceneItemList", { sceneName: cfg.scenes[0] }),
				cfg.overlay
					? this.client
							.call("GetInputSettings", { inputName: cfg.overlay.input })
							.then((r) => overlayFromUrl(r.inputSettings.url))
					: Promise.resolve(null),
			]);

		const items: ObservedItem[] = sceneItems
			.filter(
				(i) =>
					i.sceneItemEnabled === true &&
					(cfg.cameraSourcePrefix == undefined ||
						String(i.sourceName).startsWith(cfg.cameraSourcePrefix)),
			)
			.sort((a, b) => Number(a.sceneItemIndex) - Number(b.sceneItemIndex))
			.map((i) => ({
				source: String(i.sourceName),
				...rectFromTransform(i.sceneItemTransform as Record<string, any>),
			}));

		return { scene: currentProgramSceneName, items, overlay };
	}

	#notifyChange() {
		clearTimeout(this.#changeTimer);
		this.#changeTimer = setTimeout(() => {
			this.#changeListeners.forEach((l) => l());
		}, changeDebounceMs);
	}

	async applyLayout(plan: LayoutPlan): Promise<ApplyResult> {
		if (!this.#connected) {
			throw errors.ErrBackendUnavailable;
		}
		const cfg = this.#config.layout;
		const placedSources = new Set(
			plan.placements.map((p) => p.camera.obs.source),
		);
		const isCamera = (source: string) =>
			placedSources.has(source) ||
			(cfg.cameraSourcePrefix != undefined &&
				source.startsWith(cfg.cameraSourcePrefix));

		// Read every target scene first and fail before touching anything if a
		// placed camera is missing from one of them.
		const scenes = await Promise.all(
			cfg.scenes.map(async (sceneName) => {
				const { sceneItems } = await this.client.call("GetSceneItemList", {
					sceneName,
				});
				const bySource = new Map(
					sceneItems.map((i) => [String(i.sourceName), i]),
				);
				for (const p of plan.placements) {
					if (!bySource.has(p.camera.obs.source)) {
						throw new Error(
							`Camera '${p.cameraId}' (${p.camera.obs.source}) is not in scene '${sceneName}'`,
						);
					}
				}
				return { sceneName, sceneItems, bySource };
			}),
		);

		const requests: RequestBatchRequest[] = [];
		for (const { sceneName, sceneItems, bySource } of scenes) {
			// Placed items keep the index slots they already occupy, reassigned so
			// higher z (or later slot) sits on top. Underlays and overlays don't move.
			const placed = plan.placements.map((p) => ({
				p,
				item: bySource.get(p.camera.obs.source)!,
			}));
			const indices = placed
				.map(({ item }) => Number(item.sceneItemIndex))
				.sort((a, b) => a - b);
			const stacked = [...placed].sort(
				(a, b) =>
					(a.p.slot.z ?? a.p.slotIndex) - (b.p.slot.z ?? b.p.slotIndex) ||
					a.p.slotIndex - b.p.slotIndex,
			);

			for (const { p, item } of placed) {
				const sceneItemId = Number(item.sceneItemId);
				const crop = {
					top: p.slot.crop?.top ?? 0,
					right: p.slot.crop?.right ?? 0,
					bottom: p.slot.crop?.bottom ?? 0,
					left: p.slot.crop?.left ?? 0,
				};
				// Camera sources are nested canvas-sized scenes.
				const visibleWidth = plan.canvas.width - crop.left - crop.right;
				const visibleHeight = plan.canvas.height - crop.top - crop.bottom;
				requests.push({
					requestType: "SetSceneItemTransform",
					requestData: {
						sceneName,
						sceneItemId,
						sceneItemTransform: {
							alignment: alignTopLeft,
							boundsType: "OBS_BOUNDS_NONE",
							rotation: 0,
							positionX: p.slot.x,
							positionY: p.slot.y,
							scaleX: p.slot.width / visibleWidth,
							scaleY: p.slot.height / visibleHeight,
							cropTop: crop.top,
							cropRight: crop.right,
							cropBottom: crop.bottom,
							cropLeft: crop.left,
						},
					},
				});
			}
			stacked.forEach(({ item }, i) => {
				requests.push({
					requestType: "SetSceneItemIndex",
					requestData: {
						sceneName,
						sceneItemId: Number(item.sceneItemId),
						sceneItemIndex: indices[i],
					},
				});
			});
			for (const item of sceneItems) {
				const source = String(item.sourceName);
				if (!isCamera(source)) continue;
				const enabled = placedSources.has(source);
				if (item.sceneItemEnabled === enabled) continue;
				requests.push({
					requestType: "SetSceneItemEnabled",
					requestData: {
						sceneName,
						sceneItemId: Number(item.sceneItemId),
						sceneItemEnabled: enabled,
					},
				});
			}
		}

		if (cfg.overlay) {
			const params = [
				plan.layout.overlay ? `layout=${plan.layout.overlay}` : "",
				cfg.overlay.params ?? "",
			]
				.filter(Boolean)
				.join("&");
			requests.push({
				requestType: "SetInputSettings",
				requestData: {
					inputName: cfg.overlay.input,
					inputSettings: {
						url: params
							? `${cfg.overlay.baseUrl}?${params}`
							: cfg.overlay.baseUrl,
					},
				},
			});
		}
		if (cfg.programScene) {
			requests.push({
				requestType: "SetCurrentProgramScene",
				requestData: { sceneName: cfg.programScene },
			});
		}

		const results = await this.client.callBatch(requests, {
			haltOnFailure: true,
		});
		for (const r of results) {
			if (!r.requestStatus.result) {
				throw errors.ErrBackendCallFailed(
					`${r.requestType}: ${r.requestStatus.comment}`,
				);
			}
		}
		if (results.length !== requests.length) {
			throw errors.ErrBackendCallFailed("batch halted before completing");
		}
		return { scene: cfg.programScene };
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

// Top-left box of an item on the canvas, whatever its alignment or bounds.
function rectFromTransform(t: Record<string, any>) {
	const bounded = t.boundsType && t.boundsType !== "OBS_BOUNDS_NONE";
	const width = Number(bounded ? t.boundsWidth : t.width);
	const height = Number(bounded ? t.boundsHeight : t.height);
	const align = Number(t.alignment ?? alignTopLeft);
	// OBS alignment bits: 1 left, 2 right, 4 top, 8 bottom; none means center.
	const x =
		Number(t.positionX) - (align & 1 ? 0 : align & 2 ? width : width / 2);
	const y =
		Number(t.positionY) - (align & 4 ? 0 : align & 8 ? height : height / 2);
	return { x, y, width, height };
}

function overlayFromUrl(url: unknown): string | null {
	try {
		return new URL(String(url)).searchParams.get("layout");
	} catch {
		return null;
	}
}
