# compositor-api

Scene management service for the Alveus camera control system. It receives
layout commands over HTTP and drives the stream layout backend: OBS first,
later a web-based compositor page.

Structure and conventions follow [alveusgg/control-api](https://github.com/alveusgg/control-api).

## API

All routes need `Authorization: ApiKey <SHARED_KEY>`. OpenAPI docs are served
at `/openapi`.

### `GET /layout`

What is being shown: the program `scene`, the configured `layout` that
matches the layout scene, `cameras` (one entry per slot, `null` when empty),
each slot's geometry and camera, the overlay variant, and `updatedAt`.

This is the service's own state; reads never go to OBS. The state is kept in
step with OBS separately: on connect, and whenever OBS reports a change to the
program scene, the layout scene's items, or the overlay, the service reads
what is shown and adopts it. If the cameras on screen don't fit any
configured layout, `layout` is `null` and `slots` describe them as they are.

### `POST /layout/swap`

```json
{ "target": 1, "destination": 4 }
```

Swaps the cameras in two slots (1-based) of the active layout; swapping with
an empty slot moves the camera there. Both must be within the active layout's
slots (`400` otherwise), and there must be an active configured layout (`409`
if what is shown matches none). Swaps are applied against the current state
in order, so back-to-back swaps compose. Returns the new state.

### `PUT /layout/slots/{slot}`

```json
{ "camera": "fox" }
```

Puts a camera into a slot (1-based) of the active layout, taking off whatever
was there; `"camera": null` empties the slot. The slot must be in range
(`400`). A camera already on screen in another slot is rejected with `409`
rather than moved; use swap for that.

### `POST /layout/replace`

```json
{ "target": "wolf", "camera": "fox" }
```

Takes `target` off screen and puts `camera` in its slot. The slot is looked up
when the change is applied, so it is right even if the layout changed since
the client last looked. `409` if `target` is not on screen or `camera`
already is.

Both return the new state, and like swap they need an active configured
layout (`409` otherwise).

## Events

Websocket clients (`ws://host:3131/?authorization=ApiKey%20<key>`) receive a
`layout` event with the full state (same shape as `GET /layout`) whenever it
changes, whether the change came through the API or was made in OBS.

### `POST /layout`

```json
{ "layout": "6boxbig", "cameras": ["pasture", "fox", null, "wolf"] }
```

Shows the layout with `cameras[i]` in slot `i + 1`. `null` or a short list
leaves slots empty. Unknown layouts or cameras, more cameras than slots, and
the same camera twice are rejected with `400` before anything changes. Returns
the new state (same shape as `GET /layout`) and broadcasts it to websocket clients as a `layout` event.
Layout writes are queued, so concurrent requests apply one after another.

## Configuration

- `configs/service.json`: ports, active backend, enabled modules.
- `configs/obs.json`: OBS websocket URL. Non-loopback hosts are refused unless
  `allowRemote` is true.
- `configs/layouts.json`: named layouts. Each slot is a box in canvas pixels
  (`x`, `y`, `width`, `height`, optional `crop`, `z`, `label`); a layout may
  name the alveus.gg overlay variant to show. Cameras fill slots in order, and
  a layout may be loaded with fewer cameras than slots (the rest stay empty).
- `configs/cameras.json`: camera IDs the API accepts, with the OBS source that
  shows each one.

Both layout and camera configs are validated at startup.

## Local OBS test setup

`scripts/local-obs` builds a local OBS scene collection that approximates the
production layout the chatbot drives (reverse engineered from alveusgg/chatbot,
not exported from production). Camera feeds are colored cards with labels:

- `fullcam <name>` scenes, one per camera in `configs/cameras.json`
- `Custom Cams` / `Custom Cams2`, which nest every `fullcam` scene (hidden),
  plus border and overlay items, matching what the chatbot's `setCustomCams`
  toggles and transforms
- A few standalone scenes the chatbot switches to directly (Pasture, BRB, ...)

It creates a separate `Compositor Local` profile (1920x1080) and scene
collection, so your own OBS settings are left alone. Enable the websocket
server in OBS (Tools > WebSocket Server Settings), copy `.env.example` to
`.env`, then:

```
npm install
npm run seed:obs            # first time
npm run seed:obs -- --reset # rebuild after editing fixture.json
```

The script only connects to loopback addresses.
