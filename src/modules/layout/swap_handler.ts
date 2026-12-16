import { createFactory } from "hono/factory";
import * as z from "zod";

import * as constants from "@/constants";
import { LayoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver, validator } from "hono-openapi";
import { layoutStateSchema } from "./schemas";
import { respondWithLayoutChange } from "./respond";

// Slots are 1-based. Target and destination are interchangeable; the names
// just make a request easier to read.
const swapAdapter = z.object({
	target: z.number().int().min(1),
	destination: z.number().int().min(1),
});

const SwapHandler: Handler = {
	openapi: describeRoute({
		summary: "Swap slots",
		tags: ["Layout"],
		description:
			"Swap the cameras in two slots of the active layout. Swapping with an empty slot moves the camera there.",
		responses: {
			200: {
				description: "Swap applied",
				content: {
					"application/json": { schema: resolver(layoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(
			validator("json", swapAdapter),
			async (ctx) => {
				const { target, destination } = ctx.req.valid("json");

				return respondWithLayoutChange(ctx, () =>
					LayoutManager.swap(target, destination),
				);
			},
		);
	},
};

export default SwapHandler;
