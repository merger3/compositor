# compositor-api

Scene management service for the Alveus camera control system. It receives
layout commands over HTTP and drives the stream layout backend: OBS first,
later a web-based compositor page.

Structure and conventions follow [alveusgg/control-api](https://github.com/alveusgg/control-api).

## Local OBS test setup

`scripts/local-obs` builds a local OBS scene collection that approximates the
production layout the chatbot drives (reverse engineered from alveusgg/chatbot,
not exported from production). Camera feeds are colored cards with labels:

- `fullcam <name>` scenes, one per camera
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
