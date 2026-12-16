import { createFactory } from "hono/factory";

import * as constants from "@/constants";
import { LayoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver } from "hono-openapi";
import { layoutStateSchema } from "./schemas";

const GetLayoutHandler: Handler = {
	openapi: describeRoute({
		summary: "Get layout",
		tags: ["Layout"],
		description:
			"The current layout as this service last applied it: layout name, camera per slot, slot geometry and overlay. Fields are null until a layout has been applied since startup.",
		responses: {
			200: {
				description: "Current layout state",
				content: {
					"application/json": { schema: resolver(layoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(async (ctx) => {
			return ctx.json(LayoutManager.getState());
		});
	},
};

export default GetLayoutHandler;
