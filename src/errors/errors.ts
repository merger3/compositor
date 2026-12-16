// prettier-ignore
export const ErrAuthFailed          = new Error(`Authorization Failed`);
// prettier-ignore
export const ErrBackendUnavailable  = new Error("Layout backend is not connected");
// prettier-ignore
export const ErrBackendCallFailed   = (cause: any) => new Error("Layout backend call failed", { cause: cause });
// prettier-ignore
export const ErrUnknownLayout       = (name: string) => new Error(`No layout named '${name}'`);
// prettier-ignore
export const ErrUnknownCameras      = (ids: string[]) => new Error(`Unknown camera(s): ${ids.join(", ")}`);
// prettier-ignore
export const ErrTooManyCameras      = (layout: string, slots: number, given: number) => new Error(`Layout '${layout}' has ${slots} slot(s) but ${given} cameras were given`);
// prettier-ignore
export const ErrDuplicateCameras    = (ids: string[]) => new Error(`Camera(s) placed more than once: ${ids.join(", ")}`);
// prettier-ignore
export const ErrNoActiveLayout      = new Error("No configured layout is active");
// prettier-ignore
export const ErrSlotOutOfRange      = (layout: string, slots: number, given: number[]) => new Error(`Slot(s) ${given.join(", ")} out of range: layout '${layout}' has slots 1-${slots}`);
// prettier-ignore
export const ErrCameraNotShown      = (camera: string) => new Error(`Camera '${camera}' is not on screen`);
// prettier-ignore
export const ErrCameraAlreadyShown  = (camera: string, slot: number) => new Error(`Camera '${camera}' is already on screen in slot ${slot}; use swap to move it`);
// prettier-ignore
export const ErrCamerasLocked       = (cameras: string[]) => new Error(`Camera(s) locked by the chatbot: ${cameras.join(", ")}. Locked cameras can't be added, removed or moved.`);
// prettier-ignore
export const ErrLockoutsUnknown     = new Error("Camera lockouts aren't known yet (waiting for the chatbot's lock list in chat), so layout changes are refused");

// A request that is well-formed but can't be applied; carries an ErrorCode.
export class LayoutRequestError extends Error {
	readonly code: number;
	constructor(code: number, error: Error) {
		super(error.message);
		this.code = code;
	}
}
