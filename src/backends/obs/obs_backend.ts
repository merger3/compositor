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
	Placement,
	ObservedLayout,
} from "@/backends/backend";
import { StreamDirectory } from "@/backends/streams";
import * as errors from "@/errors/errors";
import type { Camera } from "@/models";
import { isLoopback } from "@/utils";

export interface OBSConfig {
	url: string;
	// Off by default: phase 1 only ever talks to a local OBS. Turning this on
	// is the deliberate step that lets the service reach a remote instance.
	allowRemote: boolean;
	layout: {
		// Scenes holding the camera slots; each gets the same layout.
		scenes: string[];
		// Switched to after a layout is applied, as the chatbot does. Optional.
		programScene?: string;
		// The fixed camera slots, as the chatbot (obsrebuilt) sets them up. Each
		// slot is a scene item ({n} is 1..count) holding a media source whose
		// URL is set to the camera's stream, and optionally a text source for
		// the camera's name.
		slots: {
			count: number;
			item: string;
			media: string;
			label?: string;
		};
		// Other scene items whose source starts with this (the chatbot's
		// non-camera sources: phone, pc and so on) are hidden by every layout.
		hideSourcePrefix?: string;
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

// A text source's width updates a moment after its text does.
const labelSettleMs = 150;

const minRetryMs = 250;
const maxRetryMs = 30_000;

interface PhysicalSlot {
	n: number;
	item: string;
	media: string;
	label?: string;
	// What its media source is pulling now.
	camera: string | null;
	url: string;
	enabled: boolean;
}

/**
 * Drives the chatbot's "Custom Cams" scenes the way production is set up
 * (chatbot branch obsrebuilt): a fixed set of slot items, each holding one
 * media source. Showing a camera means pointing a slot's media source at the
 * camera's stream and moving the slot into a layout box.
 *
 * A camera already streaming in a slot stays in that slot: a swap or a
 * layout change only moves slot items, so nothing on screen reconnects.
 * Only a camera that isn't up yet costs a reconnect, and slots left unused
 * are emptied so OBS stops pulling them.
 */
export class OBSBackend implements LayoutBackend {
	readonly name = "obs";
	readonly client = new OBSWebSocket();

	#config: OBSConfig;
	#streams: StreamDirectory;
	#password: string | undefined;
	#connected = false;
	#shouldReconnect = true;
	#retryMs = minRetryMs;
	#retryTimer: NodeJS.Timeout | undefined;
	#versionInfo: Record<string, any> = {};
	#changeListeners: (() => void)[] = [];
	#changeTimer: NodeJS.Timeout | undefined;

	constructor(config: OBSConfig, cameras: Record<string, Camera>) {
		if (!config?.url) {
			throw new Error("OBS config missing 'url'");
		}
		if (!config.allowRemote && !isLoopback(config.url)) {
			throw new Error(
				`Refusing to connect to non-local OBS at ${config.url} (set allowRemote in configs/obs.json)`,
			);
		}
		if (!config.layout?.slots?.count) {
			throw new Error("OBS config missing 'layout.slots'");
		}
		this.#config = config;
		this.#streams = new StreamDirectory(cameras);
		this.#password = process.env[constants.obsPasswordKey] || undefined;
		if (!this.#streams.credentialsSet) {
			console.log(
				`[OBS] ${constants.cameraRtspUserKey}/${constants.cameraRtspPasswordKey} not set; camera streams will fail to authenticate`,
			);
		}

		this.client.on("Identified", () => {
			this.#connected = true;
			this.#retryMs = minRetryMs;
			console.log(`[OBS] Connected to ${this.#config.url}`);
			// Anything may have changed while we were away.
			this.#notifyChange();
		});

		const layoutScene = config.layout.scenes[0];
		const inLayoutScene = (e: { sceneName?: string }) => {
			if (e.sceneName === layoutScene) this.#notifyChange();
		};
		const watchedInputs = new Set([
			...this.#slotNames().map((s) => s.media),
			...(config.layout.overlay ? [config.layout.overlay.input] : []),
		]);
		this.client.on("CurrentProgramSceneChanged", () => this.#notifyChange());
		this.client.on("CurrentSceneCollectionChanged", () => this.#notifyChange());
		this.client.on("SceneNameChanged", () => this.#notifyChange());
		this.client.on("SceneItemEnableStateChanged", inLayoutScene);
		this.client.on("SceneItemTransformChanged", inLayoutScene);
		this.client.on("SceneItemCreated", inLayoutScene);
		this.client.on("SceneItemRemoved", inLayoutScene);
		this.client.on("SceneItemListReindexed", inLayoutScene);
		// A slot's camera is its media source's URL.
		this.client.on("InputSettingsChanged", (e) => {
			if (watchedInputs.has(e.inputName)) this.#notifyChange();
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
		// So streams set by IP (the chatbot's) are recognized too.
		await this.#streams.resolveAddresses();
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
		const [{ currentProgramSceneName }, { sceneItems }, slots, overlay] =
			await Promise.all([
				this.client.call("GetCurrentProgramScene"),
				this.client.call("GetSceneItemList", { sceneName: cfg.scenes[0] }),
				this.#readSlots(),
				cfg.overlay
					? this.client
							.call("GetInputSettings", { inputName: cfg.overlay.input })
							.then((r) => overlayFromUrl(r.inputSettings.url))
					: Promise.resolve(null),
			]);
		const byItem = new Map(slots.map((s) => [s.item, s]));
		const hidePrefix = cfg.hideSourcePrefix;

		const items: ObservedItem[] = sceneItems
			.filter((i) => i.sceneItemEnabled === true)
			.sort((a, b) => Number(a.sceneItemIndex) - Number(b.sceneItemIndex))
			.flatMap((i) => {
				const name = String(i.sourceName);
				const rect = rectFromTransform(
					i.sceneItemTransform as Record<string, any>,
				);
				const slot = byItem.get(name);
				if (slot) {
					return [
						{
							camera: slot.camera,
							source: `${name} (${this.#streams.describe(slot.url)})`,
							...rect,
						},
					];
				}
				// Something else in a camera box, such as the chatbot's phone feed.
				if (hidePrefix != undefined && name.startsWith(hidePrefix)) {
					return [{ camera: null, source: name, ...rect }];
				}
				return [];
			});

		return { scene: currentProgramSceneName, items, overlay };
	}

	async applyLayout(plan: LayoutPlan): Promise<ApplyResult> {
		if (!this.#connected) {
			throw errors.ErrBackendUnavailable;
		}
		const cfg = this.#config.layout;
		if (plan.placements.length > cfg.slots.count) {
			throw new Error(
				`Layout '${plan.name}' shows ${plan.placements.length} cameras but configs/obs.json has ${cfg.slots.count} slots`,
			);
		}

		// Read everything first and fail before touching anything if a slot is
		// missing from one of the scenes.
		const [physical, scenes] = await Promise.all([
			this.#readSlots(),
			Promise.all(
				cfg.scenes.map(async (sceneName) => {
					const { sceneItems } = await this.client.call("GetSceneItemList", {
						sceneName,
					});
					const bySource = new Map(
						sceneItems.map((i) => [String(i.sourceName), i]),
					);
					return { sceneName, sceneItems, bySource };
				}),
			),
		]);
		// Production's Custom Cams may hold fewer slots than configured; use the
		// ones every scene has.
		const usable = physical.filter((slot) =>
			scenes.every(({ bySource }) => bySource.has(slot.item)),
		);
		if (plan.placements.length > usable.length) {
			throw new Error(
				`Layout '${plan.name}' shows ${plan.placements.length} cameras but only ${usable.length} slots are in every scene`,
			);
		}
		const assigned = assignSlots(plan.placements, usable);

		const requests: RequestBatchRequest[] = [];
		const relabel: PhysicalSlot[] = [];

		// Point slots at their new cameras; empty the ones left over.
		for (const slot of usable) {
			const placement = assigned.get(slot.n);
			const want = placement?.cameraId ?? null;
			if (want === slot.camera && (want !== null || slot.url === "")) continue;
			const inputSettings: Record<string, string | boolean> = {
				is_local_file: false,
				input: want ? this.#streams.urlFor(want) : "",
			};
			const options = want ? this.#streams.ffmpegOptions(want) : undefined;
			if (options) inputSettings.ffmpeg_options = options;
			requests.push({
				requestType: "SetInputSettings",
				requestData: { inputName: slot.media, inputSettings },
			});
			if (slot.label) {
				requests.push({
					requestType: "SetInputSettings",
					requestData: {
						inputName: slot.label,
						inputSettings: {
							text: placement?.camera.label ?? "",
						},
					},
				});
				if (want) relabel.push(slot);
			}
		}

		for (const { sceneName, sceneItems, bySource } of scenes) {
			const used = [...assigned].map(([n, p]) => ({
				p,
				item: bySource.get(this.#slotNames()[n - 1].item)!,
			}));
			for (const { p, item } of used) {
				requests.push({
					requestType: "SetSceneItemTransform",
					requestData: {
						sceneName,
						sceneItemId: Number(item.sceneItemId),
						sceneItemTransform: slotTransform(p, plan.canvas),
					},
				});
			}
			// Used slots keep the stack positions they already hold, reassigned
			// so higher z (or later slot) sits on top. Nothing else moves.
			const indices = used
				.map(({ item }) => Number(item.sceneItemIndex))
				.sort((a, b) => a - b);
			[...used]
				.sort(
					(a, b) =>
						(a.p.slot.z ?? a.p.slotIndex) - (b.p.slot.z ?? b.p.slotIndex) ||
						a.p.slotIndex - b.p.slotIndex,
				)
				.forEach(({ item }, i) => {
					requests.push({
						requestType: "SetSceneItemIndex",
						requestData: {
							sceneName,
							sceneItemId: Number(item.sceneItemId),
							sceneItemIndex: indices[i],
						},
					});
				});

			const usedItems = new Set(used.map(({ item }) => item.sceneItemId));
			const slotItems = new Set(this.#slotNames().map((s) => s.item));
			for (const item of sceneItems) {
				const source = String(item.sourceName);
				const managed =
					slotItems.has(source) ||
					(cfg.hideSourcePrefix != undefined &&
						source.startsWith(cfg.hideSourcePrefix));
				if (!managed) continue;
				const enabled = usedItems.has(item.sceneItemId);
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
		if (relabel.length) {
			setTimeout(() => {
				this.#centerLabels(relabel, plan.canvas.width).catch((err) =>
					console.log(`[OBS] Centering labels failed: ${err.message}`),
				);
			}, labelSettleMs);
		}
		return { scene: cfg.programScene };
	}

	#slotNames() {
		const { count, item, media, label } = this.#config.layout.slots;
		const fill = (template: string, n: number) =>
			template.replaceAll("{n}", String(n));
		return Array.from({ length: count }, (_, i) => ({
			n: i + 1,
			item: fill(item, i + 1),
			media: fill(media, i + 1),
			...(label != undefined && { label: fill(label, i + 1) }),
		}));
	}

	// Each slot, with the camera its media source is pulling.
	async #readSlots(): Promise<PhysicalSlot[]> {
		const layoutScene = this.#config.layout.scenes[0];
		const { sceneItems } = await this.client.call("GetSceneItemList", {
			sceneName: layoutScene,
		});
		const enabled = new Map(
			sceneItems.map((i) => [String(i.sourceName), i.sceneItemEnabled]),
		);
		const slots = await Promise.all(
			this.#slotNames().map(async (slot): Promise<PhysicalSlot[]> => {
				const inputSettings = await this.client
					.call("GetInputSettings", { inputName: slot.media })
					.then((r) => r.inputSettings)
					.catch(() => null);
				if (!inputSettings) return [];
				const url = String(inputSettings.input ?? "");
				return [
					{
						...slot,
						url,
						camera: this.#streams.cameraForUrl(url),
						enabled: enabled.get(slot.item) === true,
					},
				];
			}),
		);
		// A slot whose media source doesn't exist is left out.
		return slots.flat();
	}

	// Centers each changed name across its slot, as the chatbot does.
	async #centerLabels(slots: PhysicalSlot[], canvasWidth: number) {
		for (const slot of slots) {
			const { sceneItemId } = await this.client.call("GetSceneItemId", {
				sceneName: slot.item,
				sourceName: slot.label!,
			});
			const { sceneItemTransform: t } = await this.client.call(
				"GetSceneItemTransform",
				{ sceneName: slot.item, sceneItemId },
			);
			const width = Number(t.width);
			const align = Number(t.alignment ?? alignTopLeft);
			// Position is the left edge, the center or the right edge.
			const left = (canvasWidth - width) / 2;
			const positionX =
				align & 1 ? left : align & 2 ? left + width : canvasWidth / 2;
			await this.client.call("SetSceneItemTransform", {
				sceneName: slot.item,
				sceneItemId,
				sceneItemTransform: { positionX },
			});
		}
	}

	#notifyChange() {
		clearTimeout(this.#changeTimer);
		this.#changeTimer = setTimeout(() => {
			this.#changeListeners.forEach((l) => l());
		}, changeDebounceMs);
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

/**
 * Picks a physical slot for each placement. A camera already in a slot stays
 * there (a visible one first), so moving it never reconnects its stream. The
 * rest go to slots whose camera isn't wanted, lowest number first.
 */
export function assignSlots(
	placements: Placement[],
	physical: { n: number; camera: string | null; enabled: boolean }[],
): Map<number, Placement> {
	const assigned = new Map<number, Placement>();
	const pending: Placement[] = [];
	const ranked = [...physical].sort(
		(a, b) => Number(b.enabled) - Number(a.enabled) || a.n - b.n,
	);
	for (const p of placements) {
		const slot = ranked.find(
			(s) => !assigned.has(s.n) && s.camera === p.cameraId,
		);
		if (slot) assigned.set(slot.n, p);
		else pending.push(p);
	}
	const wanted = new Set(placements.map((p) => p.cameraId));
	const free = physical
		.filter((s) => !assigned.has(s.n))
		.sort(
			(a, b) =>
				Number(a.camera !== null && wanted.has(a.camera)) -
					Number(b.camera !== null && wanted.has(b.camera)) || a.n - b.n,
		);
	pending.forEach((p, i) => assigned.set(free[i].n, p));
	return assigned;
}

// Slots are nested canvas-sized scenes, scaled and cropped into the box.
function slotTransform(
	p: Placement,
	canvas: { width: number; height: number },
) {
	const crop = {
		top: p.slot.crop?.top ?? 0,
		right: p.slot.crop?.right ?? 0,
		bottom: p.slot.crop?.bottom ?? 0,
		left: p.slot.crop?.left ?? 0,
	};
	const visibleWidth = canvas.width - crop.left - crop.right;
	const visibleHeight = canvas.height - crop.top - crop.bottom;
	return {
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
	};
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
