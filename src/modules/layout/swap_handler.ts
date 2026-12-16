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
import { layoutStateSchema } from "./schemas";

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

				if (!BackendManager.backend.isConnected()) {
					return APIErrorResponse(
						ctx,
						http.HTTP_STATUS_SERVICE_UNAVAILABLE,
						ErrorCode.BackendUnavailable,
						errors.ErrBackendUnavailable,
					);
				}

				try {
					return ctx.json(await LayoutManager.swap(target, destination));
				} catch (error) {
					if (error instanceof LayoutRequestError) {
						return APIErrorResponse(
							ctx,
							error.code === ErrorCode.NoActiveLayoutCode
								? http.HTTP_STATUS_CONFLICT
								: http.HTTP_STATUS_BAD_REQUEST,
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

export default SwapHandler;
