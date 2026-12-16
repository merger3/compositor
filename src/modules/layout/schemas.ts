import * as z from "zod";

export const layoutStateSchema = z.object({
	scene: z.string().nullable(),
	layout: z.string().nullable(),
	cameras: z.array(z.string().nullable()),
	slots: z.array(
		z.object({
			slot: z.number(),
			label: z.string().optional(),
			x: z.number(),
			y: z.number(),
			width: z.number(),
			height: z.number(),
			camera: z.string().nullable(),
		}),
	),
	overlay: z.string().nullable(),
	updatedAt: z.number().nullable(),
});
