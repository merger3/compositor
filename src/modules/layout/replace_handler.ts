import { createFactory } from "hono/factory";
import * as z from "zod";

import * as constants from "@/constants";
import { LayoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver, validator } from "hono-openapi";
import { layoutStateSchema } from "./schemas";
import { respondWithLayoutChange } from "./respond";

const replaceAdapter = z.object({
	// Camera currently on screen to take off.
	target: z.string().min(1).max(100),
	// Camera to put in its slot.
	camera: z.string().min(1).max(100),
});

const ReplaceHandler: Handler = {
	openapi: describeRoute({
		summary: "Replace camera",
		tags: ["Layout"],
		description:
			"Take a camera off screen and put another in its slot. 409 if the target isn't on screen or the new camera already is.",
		responses: {
			200: {
				description: "Camera replaced",
				content: {
					"application/json": { schema: resolver(layoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(
			validator("json", replaceAdapter),
			async (ctx) => {
				const { target, camera } = ctx.req.valid("json");
				return respondWithLayoutChange(ctx, () =>
					LayoutManager.replace(target, camera),
				);
			},
		);
	},
};

export default ReplaceHandler;
