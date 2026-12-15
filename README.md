# compositor-api

Scene management service for the Alveus camera control system. It receives
layout commands over HTTP and drives the stream layout backend: OBS first,
later a web-based compositor page.

Structure and conventions follow [alveusgg/control-api](https://github.com/alveusgg/control-api).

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
