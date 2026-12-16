/**
 * Builds a local OBS scene collection that roughly mirrors the production
 * layout the chatbot drives, so the API can be tested without production.
 *
 * Usage: OBS_WS_URL=ws://127.0.0.1:4455 OBS_WS_PASSWORD=... npm run seed:obs [-- --reset]
 *
 * Refuses non-loopback hosts on purpose: this script creates and switches
 * scene collections and must never be pointed at a production instance.
 */
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { OBSWebSocket } from "obs-websocket-js";

interface Camera {
	name: string;
	color: string;
}

interface Fixture {
	collectionName: string;
	canvas: { width: number; height: number };
	cameras: Camera[];
	customCamScenes: string[];
	customCamUnderlays: string[];
	borders: string[];
	overlays: string[];
	overlayBrowserSource?: { name: string; url: string };
	standaloneScenes: { name: string; camera?: string; color?: string }[];
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TEMP_SCENE = "__seed_tmp";

// OBS stores colors as ABGR integers.
function toOBSColor(hex: string, alpha = 0xff): number {
	const v = hex.replace("#", "");
	const r = parseInt(v.slice(0, 2), 16);
	const g = parseInt(v.slice(2, 4), 16);
	const b = parseInt(v.slice(4, 6), 16);
	return ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

// Stable, distinct-enough color per camera ID for ones without a fixture color.
function colorFor(id: string): string {
	let hash = 0;
	for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
	const hue = hash % 360;
	const f = (n: number) => {
		const k = (n + hue / 30) % 12;
		const v = 0.45 - 0.25 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
		return Math.round(v * 255)
			.toString(16)
			.padStart(2, "0");
	};
	return `#${f(0)}${f(8)}${f(4)}`;
}

async function main(): Promise<void> {
	const url = process.env.OBS_WS_URL ?? "ws://127.0.0.1:4455";
	const host = new URL(url).hostname;
	if (!LOOPBACK.has(host)) {
		throw new Error(`Refusing to seed non-local OBS at ${host}`);
	}

	const fixture: Fixture = JSON.parse(
		await readFile(
			join(process.cwd(), "scripts", "local-obs", "fixture.json"),
			"utf-8",
		),
	);
	const { width, height } = fixture.canvas;

	// Every camera the API knows about gets a stand-in, so any valid ID can be
	// placed in a layout locally. fixture.json only supplies colors.
	const camerasConfig = JSON.parse(
		await readFile(join(process.cwd(), "configs", "cameras.json"), "utf-8"),
	);
	const fixtureColors = new Map(fixture.cameras.map((c) => [c.name, c.color]));
	const cameras = Object.entries(
		camerasConfig.cameras as Record<
			string,
			{ obs: { source: string }; chatbot?: string }
		>,
	).map(([id, cam]) => ({
		name: id,
		source: cam.obs.source,
		// fixture.json colors are keyed by the chatbot's names.
		color:
			fixtureColors.get(cam.chatbot ?? id) ??
			fixtureColors.get(id) ??
			colorFor(id),
	}));

	const obs = new OBSWebSocket();
	await obs.connect(url, process.env.OBS_WS_PASSWORD);
	console.log(`Connected to ${url}`);

	try {
		// A dedicated profile keeps the canvas size off the user's own profile.
		const { profiles } = await obs.call("GetProfileList");
		if (profiles.includes(fixture.collectionName)) {
			await obs.call("SetCurrentProfile", {
				profileName: fixture.collectionName,
			});
		} else {
			await obs.call("CreateProfile", { profileName: fixture.collectionName });
		}
		await obs.call("SetVideoSettings", {
			baseWidth: width,
			baseHeight: height,
			outputWidth: width,
			outputHeight: height,
		});

		// OBS cannot delete a collection over the websocket, so a rerun empties
		// the existing one instead: park on a temp scene, remove everything else.
		const { sceneCollections } = await obs.call("GetSceneCollectionList");
		if (sceneCollections.includes(fixture.collectionName)) {
			if (!process.argv.includes("--reset")) {
				throw new Error(
					`Scene collection '${fixture.collectionName}' already exists. Rerun with --reset to rebuild it.`,
				);
			}
			await obs.call("SetCurrentSceneCollection", {
				sceneCollectionName: fixture.collectionName,
			});
			const { scenes } = await obs.call("GetSceneList");
			if (!scenes.some((s) => s.sceneName === TEMP_SCENE)) {
				await obs.call("CreateScene", { sceneName: TEMP_SCENE });
			}
			await obs.call("SetCurrentProgramScene", { sceneName: TEMP_SCENE });
			for (const s of scenes) {
				if (s.sceneName !== TEMP_SCENE) {
					await obs.call("RemoveScene", { sceneName: String(s.sceneName) });
				}
			}
			const { inputs } = await obs.call("GetInputList");
			for (const i of inputs) {
				// Removing scenes can already release their inputs; ignore those.
				await obs
					.call("RemoveInput", { inputName: String(i.inputName) })
					.catch(() => undefined);
			}
		} else {
			await obs.call("CreateSceneCollection", {
				sceneCollectionName: fixture.collectionName,
			});
		}

		const { inputKinds } = await obs.call("GetInputKindList", {
			unversioned: false,
		});
		const pick = (prefix: string) => {
			const kind = inputKinds
				.filter((k) => k.startsWith(prefix))
				.sort()
				.at(-1);
			if (!kind) throw new Error(`No input kind matching ${prefix}`);
			return kind;
		};
		const colorKind = pick("color_source");
		const textKind = pick(
			process.platform === "win32" ? "text_gdiplus" : "text_ft2_source",
		);

		const addColor = (scene: string, name: string, color: string) =>
			obs.call("CreateInput", {
				sceneName: scene,
				inputName: name,
				inputKind: colorKind,
				inputSettings: { color: toOBSColor(color), width, height },
			});

		const addText = (scene: string, name: string, text: string) =>
			obs.call("CreateInput", {
				sceneName: scene,
				inputName: name,
				inputKind: textKind,
				inputSettings: {
					text,
					font: { face: "Arial", size: 160, style: "Bold", flags: 1 },
					color: toOBSColor("#ffffff"),
				},
			});

		const center = async (scene: string, sceneItemId: number) => {
			await obs.call("SetSceneItemTransform", {
				sceneName: scene,
				sceneItemId,
				sceneItemTransform: {
					alignment: 0,
					positionX: width / 2,
					positionY: height / 2,
				},
			});
		};

		// Everything not in this set (the new collection's default scene, or the
		// reset temp scene) is removed once our scenes exist.
		const created = new Set<string>();

		// 1. Per-camera scenes: "fullcam <name>" with a colored card and label.
		for (const cam of cameras) {
			const scene = cam.source;
			await obs.call("CreateScene", { sceneName: scene });
			created.add(scene);
			await addColor(scene, `${cam.name} feed`, cam.color);
			const { sceneItemId } = await addText(
				scene,
				`${cam.name} label`,
				cam.name.toUpperCase(),
			);
			await center(scene, sceneItemId);
		}

		// 2. Custom Cams scenes: underlays, every fullcam scene (hidden), then
		// borders and overlays on top. Mirrors what setCustomCams expects.
		for (const ccScene of fixture.customCamScenes) {
			await obs.call("CreateScene", { sceneName: ccScene });
			created.add(ccScene);
			for (const u of fixture.customCamUnderlays) {
				await addColor(ccScene, `${ccScene} ${u}`, "#000000");
			}
			for (const cam of cameras) {
				await obs.call("CreateSceneItem", {
					sceneName: ccScene,
					sourceName: cam.source,
					sceneItemEnabled: false,
				});
			}
			for (const b of fixture.borders) {
				const name = `${ccScene} ${b}`;
				await addColor(ccScene, name, "#ffffff");
				const { sceneItemId } = await obs.call("GetSceneItemId", {
					sceneName: ccScene,
					sourceName: name,
				});
				// Thin stand-in strip; real borders are image overlays.
				await obs.call("SetInputSettings", {
					inputName: name,
					inputSettings: { width, height: 4 },
				});
				await obs.call("SetSceneItemEnabled", {
					sceneName: ccScene,
					sceneItemId,
					sceneItemEnabled: false,
				});
			}
			// The alveus.gg overlay page (borders per layout), shared by all
			// custom cam scenes like in production.
			if (fixture.overlayBrowserSource) {
				const { name, url } = fixture.overlayBrowserSource;
				if (ccScene === fixture.customCamScenes[0]) {
					await obs.call("CreateInput", {
						sceneName: ccScene,
						inputName: name,
						inputKind: "browser_source",
						inputSettings: { url, width, height },
					});
				} else {
					await obs.call("CreateSceneItem", {
						sceneName: ccScene,
						sourceName: name,
					});
				}
			}
			// Overlays alternate top-left / top-right corners.
			for (const [i, o] of fixture.overlays.entries()) {
				const { sceneItemId } = await addText(
					ccScene,
					`${ccScene} ${o}`,
					o.replace("Overlay ", ""),
				);
				const left = i % 2 === 0;
				await obs.call("SetSceneItemTransform", {
					sceneName: ccScene,
					sceneItemId,
					sceneItemTransform: {
						alignment: left ? 5 : 6, // OBS_ALIGN_TOP | LEFT/RIGHT
						positionX: left ? 40 : width - 40,
						positionY: 40,
						scaleX: 0.4,
						scaleY: 0.4,
					},
				});
			}
		}

		// 3. Standalone scenes the chatbot switches to directly.
		for (const s of fixture.standaloneScenes) {
			await obs.call("CreateScene", { sceneName: s.name });
			created.add(s.name);
			if (s.camera) {
				await obs.call("CreateSceneItem", {
					sceneName: s.name,
					sourceName: `fullcam ${s.camera}`,
				});
			} else {
				await addColor(s.name, `${s.name} card`, s.color ?? "#000000");
				const { sceneItemId } = await addText(
					s.name,
					`${s.name} label`,
					s.name,
				);
				await center(s.name, sceneItemId);
			}
		}

		await obs.call("SetCurrentProgramScene", {
			sceneName: fixture.customCamScenes[0],
		});
		const { scenes: finalScenes } = await obs.call("GetSceneList");
		for (const s of finalScenes) {
			if (!created.has(String(s.sceneName))) {
				await obs.call("RemoveScene", { sceneName: String(s.sceneName) });
			}
		}

		console.log(
			`Created '${fixture.collectionName}': ${cameras.length} cameras, ${fixture.customCamScenes.length} custom cam scenes, ${fixture.standaloneScenes.length} standalone scenes.`,
		);
	} finally {
		await obs.disconnect();
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
