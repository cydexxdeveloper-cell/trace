# Trace

A device dossier, opened from a PDF you send on WhatsApp.

You send a PDF that looks like a courier note. The person opens it, taps the button in it, and that page reads their phone: model, OS, screen, GPU, battery, network, IP, approximate address. One tap on the system prompt adds the precise position, and it keeps updating while the page is open.

- Console: `index.html`
- Target page the PDF opens: `t.html?c=<code>`
- Live: https://cydexxdeveloper-cell.github.io/trace/

## How to use it

1. Open the console and press **New**. That creates a six-character reference.
2. Type who it is for in **Name or reference**. The PDF prints that as the addressee.
3. Pick a cover: delivery note, booking slip, ID check, shift card.
4. **Build PDF**. The file downloads, or the share sheet opens so you can send it straight to WhatsApp.
5. When they open it and tap **Use my location**, the console fills in as it arrives.

Everything is stored in `localStorage` on your machine, so a reload keeps your dossiers. `?d=<code>` reopens one directly.

## What is collected

Read silently when the page loads:

- device model and OS version (Chromium high-entropy client hints), platform, architecture, CPU threads, memory, touch points
- screen resolution, available area, pixel ratio, colour depth, orientation, window size
- language, languages, timezone and offset, display mode, dark mode, in-app browser flag, referrer
- GPU renderer string, audio sample rate, installed font probe, storage quota
- battery level and charging state, connection type, downlink, round-trip time, save-data
- IP, ISP, ASN, city, region and country from an IP lookup, plus the IP's own coordinates

Only with the tap: latitude, longitude, accuracy, altitude, heading, speed, and a live stream of updates while the page stays open.

## Why a PDF and not just a link

A PDF gets opened. A bare link from an unknown sender gets ignored. The PDF also survives being forwarded, printed or filed, and its QR code works from another phone.

## The honest limits

- **The position prompt cannot be bypassed.** No web page gets GPS without the system dialog and one tap. Everything else on the page is silent.
- **iOS pauses a backgrounded tab.** The stream stops when the screen locks and resumes when the tab is open again. Android is more generous.
- **Precise position needs HTTPS.** The GitHub Pages URL is HTTPS, so it works; opening the files from disk will not.
- **Model name is Chromium-only.** Safari gives a user-agent string, not a model. That field is blank there rather than guessed.
- **Public relay.** Positions go through `ntfy.sh` on a random topic, unencrypted. Anyone who knows the code can read along. ntfy caches for 24 hours, which is what the page promises.

## Stack

Plain HTML, CSS and JS. No build step, no backend, no account.

- Transport: `ntfy.sh` topics over SSE, publishing at most once per 6 s
- Map: Leaflet with CARTO dark tiles
- Reverse geocoding: BigDataCloud
- PDF: jsPDF, built in the browser with a real QR code

## Files

```
index.html          console
t.html              page the PDF opens
assets/style.css    styles
assets/core.js      transport, maps, formatting
assets/console.js   dossier rendering, PDF builder
assets/target.js    device collector
sample-delivery-note.pdf
```
