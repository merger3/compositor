/**
 * Where API-made changes get announced so operators watching chat see them,
 * as they would see a chatbot command. Holds no connection itself: the chat
 * manager plugs a sender in when one is configured; until then (and in any
 * setup without a bot token) announcing is a no-op.
 */
export type Send = (text: string) => Promise<void>;

class Announcer {
	#send: Send | undefined;

	setSender(send: Send | undefined) {
		this.#send = send;
	}

	announce(text: string) {
		this.#send?.(text).catch((err) =>
			console.log(`[Chat] Announce failed: ${(err as Error).message}`),
		);
	}
}

export default new Announcer();
