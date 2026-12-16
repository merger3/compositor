// What this service believes is on screen. It is our own record of the last
// layout applied, never read back from the backend, so it stays meaningful
// whatever the backend is. Keeping it consistent with OBS is a separate job.
export interface SlotState {
	slot: number; // 1-based
	label?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	camera: string | null;
}

export interface LayoutState {
	// null until a layout has been applied since startup.
	layout: string | null;
	// One entry per slot; null is an empty slot.
	cameras: (string | null)[];
	slots: SlotState[];
	overlay: string | null;
	updatedAt: number | null;
}

export const emptyLayoutState: LayoutState = {
	layout: null,
	cameras: [],
	slots: [],
	overlay: null,
	updatedAt: null,
};
