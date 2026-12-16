import { createFactory } from "hono/factory";
import * as z from "zod";

import * as constants from "@/constants";
import { LayoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver, validator } from "hono-openapi";
import { layoutStateSchema } from "./schemas";
import { respondWithLayoutChange } from "./respond";

const slotParam = z.object({
	slot: z.coerce.number().int().min(1),
});

const setSlotAdapter = z.object({
	// null empties the slot.
	camera: z.string().min(1).max(100).nullable(),
});

const SetSlotHandler: Handler = {
	openapi: describeRoute({
		summary: "Set slot",
		tags: ["Layout"],
		description:
			"Put a camera into a slot (1-based) of the active layout, replacing whatever is there; null empties the slot. A camera already on screen elsewhere is rejected (use swap to move it).",
		responses: {
			200: {
				description: "Slot set",
				content: {
					"application/json": { schema: resolver(layoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(
			validator("param", slotParam),
			validator("json", setSlotAdapter),
			async (ctx) => {
				const { slot } = ctx.req.valid("param");
				const { camera } = ctx.req.valid("json");
				return respondWithLayoutChange(ctx, () =>
					LayoutManager.setSlot(slot, camera),
				);
			},
		);
	},
};

export default SetSlotHandler;
