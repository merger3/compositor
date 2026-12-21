/**
 * Builds a local OBS scene collection that roughly mirrors the production
 * layout the chatbot drives, so the API can be tested without production:
 * fixed camera slots whose media sources the API points at camera streams.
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

interface Fixture {
	collectionName: string;
	canvas: { width: number; height: number };
	slots: { count: number; scene: string; media: string; label: string };
	otherSources: { name: string; color: string }[];
	customCamScenes: string[];
	customCamUnderlays: string[];
	borders: string[];
	overlays: string[];
	overlayBrowserSource?: { name: string; url: string };
	standaloneScenes: { name: string; color: string }[];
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

		const addText = (scene: string, name: string, text: string, size = 160) =>
			obs.call("CreateInput", {
				sceneName: scene,
				inputName: name,
				inputKind: textKind,
				inputSettings: {
					text,
					font: { face: "Arial", size, style: "Bold", flags: 1 },
					color: toOBSColor("#ffffff"),
					outline: true,
					outline_size: 4,
					outline_color: toOBSColor("#000000"),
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

		// 1. Camera slots: a scene per slot holding an (empty) media source
		// stretched over the canvas, and the camera's name along the top. The
		// API fills the media source with a camera's stream URL.
		const fill = (template: string, n: number) =>
			template.replaceAll("{n}", String(n));
		const slotScenes: string[] = [];
		for (let n = 1; n <= fixture.slots.count; n++) {
			const scene = fill(fixture.slots.scene, n);
			slotScenes.push(scene);
			await obs.call("CreateScene", { sceneName: scene });
			created.add(scene);
			await addColor(scene, `${scene} background`, "#000000");
			const media = await obs.call("CreateInput", {
				sceneName: scene,
				inputName: fill(fixture.slots.media, n),
				inputKind: "ffmpeg_source",
				inputSettings: {
					is_local_file: false,
					input: "",
					// Camera streams are live; don't buffer more than needed.
					buffering_mb: 1,
					reconnect_delay_sec: 2,
					hw_decode: true,
				},
			});
			await obs.call("SetSceneItemTransform", {
				sceneName: scene,
				sceneItemId: media.sceneItemId,
				sceneItemTransform: {
					alignment: 5,
					positionX: 0,
					positionY: 0,
					boundsType: "OBS_BOUNDS_STRETCH",
					boundsWidth: width,
					boundsHeight: height,
				},
			});
			const label = await addText(scene, fill(fixture.slots.label, n), "", 72);
			await obs.call("SetSceneItemTransform", {
				sceneName: scene,
				sceneItemId: label.sceneItemId,
				sceneItemTransform: { alignment: 5, positionX: 0, positionY: 42 },
			});
		}

		// Non-camera sources the chatbot still places directly, as cards.
		for (const other of fixture.otherSources) {
			await obs.call("CreateScene", { sceneName: other.name });
			created.add(other.name);
			await addColor(other.name, `${other.name} feed`, other.color);
			const { sceneItemId } = await addText(
				other.name,
				`${other.name} label`,
				other.name.replace("fullcam ", "").toUpperCase(),
			);
			await center(other.name, sceneItemId);
		}

		// 2. Custom Cams scenes: underlays, the slots and other sources (all
		// hidden), then borders and overlays on top. Mirrors setCustomCams.
		for (const ccScene of fixture.customCamScenes) {
			await obs.call("CreateScene", { sceneName: ccScene });
			created.add(ccScene);
			for (const u of fixture.customCamUnderlays) {
				await addColor(ccScene, `${ccScene} ${u}`, "#000000");
			}
			for (const source of [
				...slotScenes,
				...fixture.otherSources.map((o) => o.name),
			]) {
				await obs.call("CreateSceneItem", {
					sceneName: ccScene,
					sourceName: source,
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
			await addColor(s.name, `${s.name} card`, s.color);
			const { sceneItemId } = await addText(s.name, `${s.name} label`, s.name);
			await center(s.name, sceneItemId);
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
			`Created '${fixture.collectionName}': ${fixture.slots.count} camera slots, ${fixture.customCamScenes.length} custom cam scenes, ${fixture.standaloneScenes.length} standalone scenes.`,
		);
	} finally {
		await obs.disconnect();
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
