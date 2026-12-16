import { createFactory } from "hono/factory";
import * as z from "zod";

import * as constants from "@/constants";
import { LockoutManager } from "@/managers";
import { type Handler } from "@/modules/module";
import { describeRoute, resolver } from "hono-openapi";

const lockoutStateSchema = z.object({
	synced: z.boolean(),
	sources: z.record(
		z.string(),
		z.object({
			connected: z.boolean(),
			required: z.boolean(),
			synced: z.boolean(),
		}),
	),
	locks: z.array(
		z.object({
			camera: z.string(),
			source: z.enum(["chatbot", "api"]),
			lockedBy: z.string().optional(),
			superUser: z.boolean(),
			lockedAt: z.number(),
			duration: z.number(),
			expiresAt: z.number().nullable(),
			active: z.boolean(),
		}),
	),
	updatedAt: z.number().nullable(),
});

const GetLockoutsHandler: Handler = {
	openapi: describeRoute({
		summary: "Get lockouts",
		tags: ["Lockouts"],
		description:
			"Camera lockouts mirrored from the chatbot. While a source that requires sync is unsynced, layout changes are refused.",
		responses: {
			200: {
				description: "Lockout state",
				content: {
					"application/json": { schema: resolver(lockoutStateSchema) },
				},
			},
		},
	}),
	handle: () => {
		return createFactory<constants.Env>().createHandlers(async (ctx) =>
			ctx.json(LockoutManager.getState()),
		);
	},
};

export default GetLockoutsHandler;
