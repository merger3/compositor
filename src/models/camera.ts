import * as z from "zod";

/**
 * Camera list (configs/cameras.json). Keys are the IDs API callers use.
 * Backend-specific details are nested per backend so phase 2 can add its own
 * (e.g. a stream URL) alongside OBS without changing the IDs.
 */
export const CameraSchema = z.object({
	obs: z.object({
		// Scene/source in OBS that shows this camera, e.g. "fullcam pasture".
		source: z.string().min(1),
	}),
});

export const CamerasConfigSchema = z.object({
	cameras: z.record(
		z.string().regex(/^[a-z0-9]+$/, "camera IDs are lowercase alphanumeric"),
		CameraSchema,
	),
});

export type Camera = z.infer<typeof CameraSchema>;
export type CamerasConfig = z.infer<typeof CamerasConfigSchema>;
