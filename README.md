# compositor-api

Scene management service for the Alveus camera control system. It receives
layout commands over HTTP and drives the stream layout backend: OBS first,
later a web-based compositor page.

Structure and conventions follow [alveusgg/control-api](https://github.com/alveusgg/control-api).
API documentation is served at `/openapi` while the service runs.

## Local testing

You need Node (see `.nvmrc`) and OBS with its websocket server enabled
(Tools > WebSocket Server Settings).

1. Install dependencies:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in `SHARED_KEY` (any string; clients
   send it as `Authorization: ApiKey <key>`), `OBS_WS_PASSWORD` (from the OBS
   websocket settings), and the camera stream credentials
   (`CAMERA_RTSP_USER`, `CAMERA_RTSP_PASSWORD`). The cameras are only
   reachable from the sanctuary network.

3. Build the local test scene collection in OBS:

   ```
   npm run seed:obs            # first time
   npm run seed:obs -- --reset # rebuild it
   ```

   This creates a separate `Compositor Local` profile (1920x1080) and scene
   collection, so your own OBS setup is left alone. It approximates the
   production layout: nine camera slots, each an empty media source the API
   fills with a camera's low-quality stream, the `Custom Cams` scenes that
   nest them, and a few standalone scenes. It only connects to a local OBS.

4. Start the service:

   ```
   npm run dev
   ```

   The API listens on port 1231 and the websocket on 3131 (see
   `configs/service.json`).

### Chat announcements (optional)

Layout changes made through the API can be posted to Twitch chat by the
service's own bot account. Without this setup they are simply off.

1. Register an app for the bot at dev.twitch.tv with redirect URL
   `http://localhost:3000`.
2. Put `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in `.env`, and the
   channel(s) to post in as `TWITCH_ANNOUNCE_CHANNELS`.
3. Run `npm run twitch:auth` and open the link it prints while signed in as
   the bot account. The token is saved to `data/twitch-token.json` (gitignored)
   and refreshed by the service from then on.

## Configuration

Everything in `configs/` is validated at startup.

- `service.json`: HTTP and websocket ports, the active backend, and which
  modules are enabled.
- `obs.json`: OBS websocket URL, the scenes the layout is applied to, and
  the camera slots in them. As in production, each slot is a scene item
  (`camslot{n}`) holding a media source (`cam{n}media`) that the API points
  at a camera's stream, and optionally a text source for its name. A camera
  already showing keeps its slot, so swaps and layout changes only move
  slots and never reconnect a stream. Non-local hosts are refused unless
  `allowRemote` is `true`.
- `layouts.json`: the canvas size and named layouts. Each slot is a box in
  canvas pixels (`x`, `y`, `width`, `height`, optional `crop`, `z`, `label`),
  and a layout can name the alveus.gg overlay variant to show.
- `cameras.json`: the camera IDs the API accepts (the control-api camera
  names), with each camera's stream host, the name shown on its slot, and
  the chatbot's name for it where different (used to read its lockouts).
- `twitch.json`: the Twitch channels watched for the chatbot's lockouts
  (read-only) and the chatbot's login. `requireSyncBeforeWrites` refuses
  layout changes until the chatbot's lock list has been seen.

Environment variables (`.env`):

- `SHARED_KEY`: API key clients must send.
- `OBS_WS_PASSWORD`: OBS websocket password.
- `OBS_WS_URL`: OBS websocket URL used by the seed script (defaults to
  `ws://127.0.0.1:4455`).
- `CAMERA_RTSP_USER`, `CAMERA_RTSP_PASSWORD`: camera stream credentials.
- `CAMERA_STREAM_PROFILE`: the stream profile pulled from each camera
  (defaults to `lq`). `CAMERA_STREAM_URL` overrides the URL template.
- `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_TOKEN_PATH`: the bot's
  Twitch app and token file, for chat announcements.
- `TWITCH_ANNOUNCE_CHANNELS`: comma-separated channels the bot posts changes
  in. Required once the bot is configured; startup fails without it.
