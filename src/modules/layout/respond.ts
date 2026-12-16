import type { Context } from "hono";
import { constants as http } from "http2";

import * as constants from "@/constants";
import { BackendManager } from "@/managers";
import { LayoutRequestError } from "@/managers/layout_manager";
import { APIErrorResponse } from "@/utils";
import { ErrorCode } from "@/errors/error_codes";
import * as errors from "@/errors/errors";

// Errors about what is on screen right now rather than the request itself.
const conflictCodes = new Set<number>([
	ErrorCode.NoActiveLayoutCode,
	ErrorCode.CameraNotShownCode,
	ErrorCode.CameraAlreadyShownCode,
	ErrorCode.CameraLockedCode,
]);

/**
 * Runs a layout change and maps its outcome to a response: the new state,
 * 400 for a bad request, 409 for a conflict with what is shown or a locked
 * camera, 503 if the backend is down or lockouts aren't known yet, 502 if the
 * backend call failed.
 */
export async function respondWithLayoutChange(
	ctx: Context<constants.Env>,
	change: () => Promise<unknown>,
): Promise<Response> {
	if (!BackendManager.backend.isConnected()) {
		return APIErrorResponse(
			ctx,
			http.HTTP_STATUS_SERVICE_UNAVAILABLE,
			ErrorCode.BackendUnavailable,
			errors.ErrBackendUnavailable,
		);
	}
	try {
		return ctx.json(await change());
	} catch (error) {
		if (error instanceof LayoutRequestError) {
			return APIErrorResponse(
				ctx,
				error.code === ErrorCode.LockoutsUnknownCode
					? http.HTTP_STATUS_SERVICE_UNAVAILABLE
					: conflictCodes.has(error.code)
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
}
