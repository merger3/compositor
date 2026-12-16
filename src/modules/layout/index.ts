import { Hono } from "hono";

import * as constants from "@/constants";
import { RegisterRoute, serveHandler, type Module } from "@/modules/module";

import GetLayoutHandler from "./get_layout_handler";
import LoadLayoutHandler from "./load_layout_handler";
import SwapHandler from "./swap_handler";
import SetSlotHandler from "./set_slot_handler";
import ReplaceHandler from "./replace_handler";

const LayoutModule: Module = {
	name: "Layout",
	basePath: "/layout",
	Initialize: (config): Hono<{ Variables: constants.Variables }> => {
		const LayoutModule = new Hono<{ Variables: constants.Variables }>();

		RegisterRoute(LayoutModule, "GET", "/", ...serveHandler(GetLayoutHandler));

		RegisterRoute(
			LayoutModule,
			"POST",
			"/",
			...serveHandler(LoadLayoutHandler),
		);

		RegisterRoute(LayoutModule, "POST", "/swap", ...serveHandler(SwapHandler));

		RegisterRoute(
			LayoutModule,
			"PUT",
			"/slots/:slot",
			...serveHandler(SetSlotHandler),
		);

		RegisterRoute(
			LayoutModule,
			"POST",
			"/replace",
			...serveHandler(ReplaceHandler),
		);

		return LayoutModule;
	},
	Shutdown: () => {},
};

export default LayoutModule;
