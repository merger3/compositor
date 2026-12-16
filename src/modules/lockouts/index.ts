import { Hono } from "hono";

import * as constants from "@/constants";
import { RegisterRoute, serveHandler, type Module } from "@/modules/module";

import GetLockoutsHandler from "./get_lockouts_handler";

const LockoutsModule: Module = {
	name: "Lockouts",
	basePath: "/lockouts",
	Initialize: (config): Hono<{ Variables: constants.Variables }> => {
		const LockoutsModule = new Hono<{ Variables: constants.Variables }>();

		RegisterRoute(
			LockoutsModule,
			"GET",
			"/",
			...serveHandler(GetLockoutsHandler),
		);

		return LockoutsModule;
	},
	Shutdown: () => {},
};

export default LockoutsModule;
