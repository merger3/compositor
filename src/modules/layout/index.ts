import { Hono } from "hono";

import * as constants from "@/constants";
import { RegisterRoute, serveHandler, type Module } from "@/modules/module";

import LoadLayoutHandler from "./load_layout_handler";

const LayoutModule: Module = {
	name: "Layout",
	basePath: "/layout",
	Initialize: (config): Hono<{ Variables: constants.Variables }> => {
		const LayoutModule = new Hono<{ Variables: constants.Variables }>();

		RegisterRoute(
			LayoutModule,
			"POST",
			"/",
			...serveHandler(LoadLayoutHandler),
		);

		return LayoutModule;
	},
	Shutdown: () => {},
};

export default LayoutModule;
