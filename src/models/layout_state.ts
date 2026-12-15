// What is currently on screen, as last applied through this service.
export interface LayoutState {
	layout: string;
	// One entry per slot; null is an empty slot.
	cameras: (string | null)[];
	updatedAt: number;
}
