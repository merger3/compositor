import * as z from "zod";

/**
 * Camera list (configs/cameras.json). Keys are the IDs API callers use: the
 * control-api camera names, so every service agrees on them. Other names
 * (the chatbot's) are mapped here and never exposed. A camera is described
 * by its stream, not by anything in OBS, so any backend that can pull a
 * stream (OBS today, the layout page in phase 2) can show it.
 */
export const CameraSchema = z.object({
	// Where the camera streams from. The URL is built from this and the
	// CAMERA_STREAM_* settings in .env (credentials only ever live there).
	stream: z.object({
		// The camera's hostname, as control-api lists it.
		host: z.string().min(1),
		// For a unit carrying several pictures (the chin unit), which one. The
		// stream profile becomes CAMERA_STREAM_PROFILE plus this number (lq1).
		view: z.int().min(1).optional(),
		// Pull over TCP: these cameras corrupt over the default UDP.
		tcp: z.boolean().optional(),
	}),
	// Name shown on the camera's slot, e.g. "Georgie (African Bullfrog)".
	label: z.string().optional(),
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
