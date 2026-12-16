import { createFactory } from "hono/factory";
import * as z from "zod";

import * as constants from "@/constants";
import { LayoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver, validator } from "hono-openapi";
import { layoutStateSchema } from "./schemas";
import { respondWithLayoutChange } from "./respond";

const loadLayoutAdapter = z.object({
	layout: z.string().min(1).max(100),
	// cameras[i] goes into slot i + 1. null leaves a slot empty, and a shorter
	// list than the layout has slots leaves the remaining slots empty.
	cameras: z.array(z.string().min(1).max(100).nullable()).max(100),
});

const LoadLayoutHandler: Handler = {
	openapi: describeRoute({
		summary: "Load layout",
		tags: ["Layout"],
		description:
			"Show a configured layout with the given cameras placed in its slots, in order",
		responses: {
			200: {
				description: "Layout applied",
				content: {
					"application/json": { schema: resolver(layoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(
			validator("json", loadLayoutAdapter),
			async (ctx) => {
				const { layout, cameras } = ctx.req.valid("json");

				return respondWithLayoutChange(ctx, () =>
					LayoutManager.apply(layout, cameras),
				);
			},
		);
	},
};

export default LoadLayoutHandler;
