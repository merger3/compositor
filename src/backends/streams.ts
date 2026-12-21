import { lookup } from "dns/promises";

import * as constants from "@/constants";
import type { Camera } from "@/models";

/**
 * Camera stream addresses, both ways: the URL to pull a camera from, and
 * which camera a URL already in the backend points at.
 *
 * Reading a URL back goes by host, so a stream set by someone else (the
 * chatbot builds its URLs from IP addresses and its own query string) is
 * still recognized as that camera. Hostnames are resolved at connect to cover
 * the IP form; nothing about the network is kept in config.
 */
export class StreamDirectory {
	#cameras: Record<string, Camera>;
	#template: string;
	#profile: string;
	#user: string;
	#password: string;
	// Host or address -> cameras on it (several only for multi-view units).
	#byHost = new Map<string, string[]>();

	constructor(cameras: Record<string, Camera>) {
		this.#cameras = cameras;
		this.#template =
			process.env[constants.cameraStreamUrlKey] ||
			constants.defaultCameraStreamUrl;
		this.#profile =
			process.env[constants.cameraStreamProfileKey] ||
			constants.defaultCameraStreamProfile;
		this.#user = process.env[constants.cameraRtspUserKey]?.trim() ?? "";
		this.#password = process.env[constants.cameraRtspPasswordKey] ?? "";
		for (const [id, camera] of Object.entries(cameras)) {
			this.#add(camera.stream.host.toLowerCase(), id);
		}
	}

	get credentialsSet(): boolean {
		return this.#user !== "" && this.#password !== "";
	}

	// Adds each camera's resolved addresses, so IP-based URLs map back too.
	async resolveAddresses(): Promise<void> {
		await Promise.all(
			Object.entries(this.#cameras).map(async ([id, camera]) => {
				try {
					const found = await lookup(camera.stream.host, { all: true });
					for (const { address } of found) this.#add(address, id);
				} catch {
					// Unresolvable from here; its hostname still maps.
				}
			}),
		);
	}

	urlFor(cameraId: string): string {
		const camera = this.#cameras[cameraId];
		if (!camera) throw new Error(`Unknown camera '${cameraId}'`);
		const profile = `${this.#profile}${camera.stream.view ?? ""}`;
		const url = new URL(
			this.#template
				.replaceAll("{host}", camera.stream.host)
				.replaceAll("{profile}", profile),
		);
		url.username = this.#user;
		url.password = this.#password;
		return url.toString();
	}

	// ffmpeg options the camera's stream needs, if any.
	ffmpegOptions(cameraId: string): string | undefined {
		return this.#cameras[cameraId]?.stream.tcp
			? "rtsp_transport=tcp"
			: undefined;
	}

	cameraForUrl(url: unknown): string | null {
		if (typeof url !== "string" || url === "") return null;
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return null;
		}
		const ids = this.#byHost.get(parsed.hostname.toLowerCase());
		if (!ids) return null;
		if (ids.length === 1) return ids[0];
		// A multi-view unit: the picture is the profile's trailing number
		// (lq2), or Axis' camera=N.
		const view = Number(
			/(\d+)$/.exec(parsed.searchParams.get("streamprofile") ?? "")?.[1] ??
				parsed.searchParams.get("camera") ??
				1,
		);
		return (
			ids.find((id) => (this.#cameras[id].stream.view ?? 1) === view) ?? ids[0]
		);
	}

	// Where a URL points, for logs: never the credentials.
	describe(url: unknown): string {
		if (typeof url !== "string" || url === "") return "(empty)";
		try {
			return new URL(url).host;
		} catch {
			return "(not a URL)";
		}
	}

	#add(host: string, id: string) {
		const ids = this.#byHost.get(host) ?? [];
		if (!ids.includes(id)) ids.push(id);
		this.#byHost.set(host, ids);
	}
}
