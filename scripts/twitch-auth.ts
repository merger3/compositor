/**
 * One-time setup of our bot's Twitch token (authorization code flow).
 *
 *   npm run twitch:auth
 *
 * Needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env, from an app
 * registered at dev.twitch.tv with redirect URL http://localhost:3000.
 * Open the printed link in a browser signed in as the BOT account and
 * approve. The token is written to TWITCH_TOKEN_PATH
 * (default data/twitch-token.json); the service refreshes it from then on.
 */
import "dotenv/config";
import { randomBytes } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import { createServer } from "http";
import { dirname } from "path";
import { exchangeCode, getTokenInfo } from "@twurple/auth";

const clientId = process.env.TWITCH_CLIENT_ID;
const clientSecret = process.env.TWITCH_CLIENT_SECRET;
const tokenPath = process.env.TWITCH_TOKEN_PATH || "data/twitch-token.json";
const port = 3000;
const redirectUri = `http://localhost:${port}`;
const scopes = ["chat:read", "chat:edit"];

if (!clientId || !clientSecret) {
	console.error("Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env first.");
	process.exit(1);
}

const state = randomBytes(16).toString("hex");
const authorizeUrl =
	"https://id.twitch.tv/oauth2/authorize?" +
	new URLSearchParams({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: "code",
		scope: scopes.join(" "),
		state,
		// Always show the consent screen, so it's clear which account approves.
		force_verify: "true",
	});

const server = createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", redirectUri);
	const code = url.searchParams.get("code");
	if (url.searchParams.get("state") !== state || !code) {
		res
			.writeHead(400)
			.end(url.searchParams.get("error_description") ?? "Bad request");
		return;
	}
	try {
		const token = await exchangeCode(clientId, clientSecret, code, redirectUri);
		const info = await getTokenInfo(token.accessToken);
		await mkdir(dirname(tokenPath), { recursive: true });
		await writeFile(tokenPath, JSON.stringify(token, null, "\t"), "utf-8");
		res
			.writeHead(200, { "Content-Type": "text/plain" })
			.end(`Saved a token for ${info.userName}. You can close this tab.`);
		console.log(
			`Saved token for '${info.userName}' (scopes: ${info.scopes.join(", ")}) to ${tokenPath}`,
		);
	} catch (err) {
		res.writeHead(500).end("Token exchange failed; see the terminal.");
		console.error(err);
	} finally {
		server.close();
	}
});

server.listen(port, () => {
	console.log(
		`Open this link signed in as the bot account:\n\n${authorizeUrl}\n`,
	);
});
