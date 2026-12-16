// What this service believes is on screen. Reads (GET /layout) always come
// from here, never from the backend. It is updated when a layout is applied
// through the API and when the backend reports a change made elsewhere.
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
	// What is on air (OBS program scene). The layout below is what is set up
	// in the layout scene, which is only on air when this is that scene.
	scene: string | null;
	// Configured layout matching what is shown; null if unknown or if what is
	// shown matches no configured layout (slots then describe it as-is).
	layout: string | null;
	// One entry per slot; null is an empty slot.
	cameras: (string | null)[];
	slots: SlotState[];
	overlay: string | null;
	updatedAt: number | null;
}

export const emptyLayoutState: LayoutState = {
	scene: null,
	layout: null,
	cameras: [],
	slots: [],
	overlay: null,
	updatedAt: null,
};
