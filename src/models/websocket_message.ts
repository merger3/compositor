// Outbound event broadcast to websocket and tunnel clients.
export interface Message {
	timestamp: number;
	event: string;
	data: any;
}
