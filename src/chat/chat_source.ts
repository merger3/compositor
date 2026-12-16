/**
 * A source of chat messages. Today that is Twitch chat, read anonymously, so
 * the service can follow the chatbot while both run in parallel. Once the
 * chatbot becomes a client of this API, this goes away or is replaced, so
 * nothing outside the chat and lockout managers should depend on it.
 *
 * Deliberately read-only: there is no send. Sending (to tell operators about
 * changes) needs a token and is a separate, explicit step.
 */
export interface ChatMessage {
	// Lowercase, without '#'.
	channel: string;
	// Lowercase login of the sender.
	login: string;
	text: string;
	// Server timestamp (ms) when available, else receive time.
	timestamp: number;
}

export interface ChatSource {
	readonly name: string;
	connect(): Promise<void>;
	disconnect(): Promise<void>;
	isConnected(): boolean;
	onMessage(listener: (message: ChatMessage) => void): void;
	// Fires on every connect and disconnect.
	onConnectionChange(listener: (connected: boolean) => void): void;
}
