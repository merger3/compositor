import * as z from "zod";

/**
 * Camera list (configs/cameras.json). Keys are the IDs API callers use: the
 * control-api camera names where one exists, so every service agrees on
 * them. Other names (OBS sources, the chatbot's) are mapped here and never
 * exposed. Backend-specific details are nested per backend so phase 2 can
 * add its own alongside OBS without changing the IDs.
 */
export const CameraSchema = z.object({
	obs: z.object({
		// Scene/source in OBS that shows this camera, e.g. "fullcam pasture".
		source: z.string().min(1),
	}),
	// The chatbot's name for this camera, used to read its lockouts during
	// migration. Defaults to the ID.
	chatbot: z.string().min(1).optional(),
});

export const CamerasConfigSchema = z.object({
	cameras: z.record(
		z.string().regex(/^[a-z0-9]+$/, "camera IDs are lowercase alphanumeric"),
		CameraSchema,
	),
});

export type Camera = z.infer<typeof CameraSchema>;
export type CamerasConfig = z.infer<typeof CamerasConfigSchema>;
