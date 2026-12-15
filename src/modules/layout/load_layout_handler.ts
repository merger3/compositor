import { createFactory } from "hono/factory";
import * as z from "zod";
import { constants as http } from "http2";

import * as constants from "@/constants";
import { BackendManager, LayoutManager } from "@/managers";
import { LayoutRequestError } from "@/managers/layout_manager";
import { type Handler } from "@/modules/module";
import { APIErrorResponse } from "@/utils";
import { ErrorCode } from "@/errors/error_codes";
import * as errors from "@/errors/errors";
import { describeRoute, resolver, validator } from "hono-openapi";

const loadLayoutAdapter = z.object({
	layout: z.string().min(1).max(100),
	// cameras[i] goes into slot i + 1. null leaves a slot empty, and a shorter
	// list than the layout has slots leaves the remaining slots empty.
	cameras: z.array(z.string().min(1).max(100).nullable()).max(100),
});

const layoutStateSchema = z.object({
	layout: z.string(),
	cameras: z.array(z.string().nullable()),
	updatedAt: z.number(),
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

				if (!BackendManager.backend.isConnected()) {
					return APIErrorResponse(
						ctx,
						http.HTTP_STATUS_SERVICE_UNAVAILABLE,
						ErrorCode.BackendUnavailable,
						errors.ErrBackendUnavailable,
					);
				}

				try {
					const state = await LayoutManager.apply(layout, cameras);
					return ctx.json(state);
				} catch (error) {
					if (error instanceof LayoutRequestError) {
						return APIErrorResponse(
							ctx,
							http.HTTP_STATUS_BAD_REQUEST,
							error.code,
							error,
						);
					}
					return APIErrorResponse(
						ctx,
						http.HTTP_STATUS_BAD_GATEWAY,
						ErrorCode.BackendCallFailed,
						error,
					);
				}
			},
		);
	},
};

export default LoadLayoutHandler;
