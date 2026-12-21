/**
 * A layout backend is whatever actually composites the stream: OBS today, the
 * standalone layout page in phase 2, the website in phase 3. Modules talk to
 * the active backend through this interface and never to OBS directly, so a
 * phase change swaps the implementation without touching the API surface.
 *
 * Two directions: applyLayout() pushes a change out; onChange()/observe()
 * let the service pull what is actually shown back into its own state when
 * something else (the chatbot, a person in OBS) changes it.
 */
import type { Camera, Layout, Slot } from "@/models";

export interface BackendStatus {
	backend: string;
	connected: boolean;
	details: Record<string, any>;
}

export interface LayoutBackend {
	readonly name: string;
	connect(): Promise<void>;
	disconnect(): Promise<void>;
	isConnected(): boolean;
	getStatus(): BackendStatus;
	// Show exactly the cameras in the plan, each in its slot. Implementations
	// must validate everything they can before changing anything visible.
	applyLayout(plan: LayoutPlan): Promise<ApplyResult>;
	// Called (debounced) whenever what is shown may have changed, including on
	// (re)connect. The listener then calls observe().
	onChange(listener: () => void): void;
	// What is shown right now, in backend-neutral terms.
	observe(): Promise<ObservedLayout>;
}

export interface ApplyResult {
	// Program scene after applying, if the backend switched it.
	scene?: string;
}

export interface ObservedItem {
	// The camera shown, or null if what is shown isn't a known camera.
	camera: string | null;
	// What the backend shows, for logs (e.g. the stream host), never secret.
	source: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ObservedLayout {
	// What is on air (the OBS program scene).
	scene: string | null;
	// Visible camera slots in the layout scene, bottom of the stack first.
	items: ObservedItem[];
	// Overlay variant currently shown, if the backend has one.
	overlay: string | null;
}

// A fully resolved layout request: names already checked against config.
export interface LayoutPlan {
	name: string;
	layout: Layout;
	canvas: { width: number; height: number };
	placements: Placement[];
}

export interface Placement {
	slotIndex: number;
	slot: Slot;
	cameraId: string;
	camera: Camera;
}
