import * as z from "zod";

/**
 * Layout config format (configs/layouts.json). Draft for review.
 *
 * Positions are in canvas pixels rather than OBS scale factors, so the same
 * definition can drive OBS now and a CSS-positioned web page later.
 */

const pixels = z.number().int().nonnegative();

export const RectSchema = z.object({
	x: pixels,
	y: pixels,
	width: pixels.min(1),
	height: pixels.min(1),
});

export const CropSchema = z.object({
	top: pixels.default(0),
	right: pixels.default(0),
	bottom: pixels.default(0),
	left: pixels.default(0),
});

export const SlotSchema = RectSchema.extend({
	// Pixels trimmed off the camera image before it is fitted into the box.
	crop: CropSchema.optional(),
	// Stacking order; higher is on top. Defaults to the slot's array position,
	// so later slots draw over earlier ones (matters for picture-in-picture).
	z: z.number().int().optional(),
	// Free-form label for humans ("main", "top left"); not used by the API.
	label: z.string().optional(),
});

export const LayoutSchema = z.object({
	description: z.string().optional(),
	// Slot 1 is the first entry. A layout request's cameras[i] goes in slots[i].
	slots: z.array(SlotSchema).min(1),
	// Which variant of the alveus.gg stream overlay (borders) to show, passed
	// as ?layout=<overlay>. Omit for no layout-specific overlay.
	overlay: z.string().optional(),
});

export const LayoutsConfigSchema = z
	.object({
		canvas: z.object({ width: pixels.min(1), height: pixels.min(1) }),
		layouts: z.record(
			z
				.string()
				.regex(/^[a-z0-9]+$/, "layout names are lowercase alphanumeric"),
			LayoutSchema,
		),
	})
	.superRefine((config, ctx) => {
		for (const [name, layout] of Object.entries(config.layouts)) {
			layout.slots.forEach((slot, i) => {
				if (
					slot.x + slot.width > config.canvas.width ||
					slot.y + slot.height > config.canvas.height
				) {
					ctx.addIssue({
						code: "custom",
						path: ["layouts", name, "slots", i],
						message: `slot ${i + 1} extends past the ${config.canvas.width}x${config.canvas.height} canvas`,
					});
				}
			});
		}
	});

export type Rect = z.infer<typeof RectSchema>;
export type Slot = z.infer<typeof SlotSchema>;
export type Layout = z.infer<typeof LayoutSchema>;
export type LayoutsConfig = z.infer<typeof LayoutsConfigSchema>;
