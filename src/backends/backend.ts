/**
 * A layout backend is whatever actually composites the stream: OBS today, the
 * standalone layout page in phase 2, the website in phase 3. Modules talk to
 * the active backend through this interface and never to OBS directly, so a
 * phase change swaps the implementation without touching the API surface.
 *
 * Kept deliberately small until the command set is agreed; layout operations
 * get added here as commands are approved.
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
	applyLayout(plan: LayoutPlan): Promise<void>;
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
