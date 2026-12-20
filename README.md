# Twinjack

Play the same songs, movies and YouTube videos on several phones at the same moment, each person with their own earphones. It is a PWA with no build step and no account.

## Put it online (GitHub Pages)

1. Create a repository, for example `twinjack`.
2. Upload everything in this folder, keeping the subfolders.
3. Open Settings, then Pages. Choose "Deploy from a branch", `main`, `/ (root)`.
4. Open the site on each phone. This copy is live at **https://twinjack-sl.github.io/**.

HTTPS is required, and GitHub Pages provides it. After you change a file, raise `V` in `sw.js` so phones pick up the update.

## How it works

- **Connection:** WebRTC data channels, directly between devices and encrypted. The phones should share a Wi-Fi network or a hotspot.
- **Finding the room:** the public PeerJS server introduces devices by room code. It needs internet and never sees your songs.
- **When phones can't reach each other directly** (mobile data, guest Wi-Fi, routers that keep devices apart), a TURN relay carries the encrypted traffic. A few free public relays are built in. For a dependable one, make a free TURN account at metered.ca and put its credentials link in `TURN_CREDENTIALS_URL` in `js/config.js`.
- **Songs:** the file is copied to every device, checked by SHA-256, then started against a shared clock. Drift is corrected continuously.
- **Movies:** any device in the room can open one (including an iPhone). The picture shows on that device and the sound goes live to everyone, through the host. The sound is read half a second ahead, so nobody hears it late.
- **YouTube:** paste a video or a playlist link. Each device runs YouTube's own player, and the others follow the host's position. Videos whose owners block embedding are skipped.
- **Browser tab:** any computer in the room (Chrome or Edge) can share a tab's sound.
- **Subtitles:** on the device showing a movie, press CC and pick an `.srt` or `.vtt` file.
- **Keyboard (computers):** Space play/pause, ← → seek 10 s, ↑ ↓ volume, N next, P previous, R resync.
- **Resync everyone:** if anyone sounds off, press it under the devices on any phone. Every device re-measures its clock and sound delay and starts again from the shared position.
- **Each device** shows whether it is in sync, its round-trip delay to the host, and "via relay" when it isn't connected directly.

## When something doesn't work

Open the app, then press **Something not working? Check this device** (or Sound settings → Check this device, inside a room). It plays two beeps and tests the room server, same-Wi-Fi, internet and relay routes, then shows a report you can copy and send.

## Limits set by phones and browsers

- Bluetooth can't carry the sound between phones from a web app.
- Sound from Spotify, Apple Music, Netflix and other apps can't be captured by a web page on a phone.
- Keep the app on screen. An iPhone pauses web audio when it locks.
- On iPhone, the first play of a movie has to be tapped on the phone that has the movie.

## Files

| File | Job |
|---|---|
| `js/clock.js` | Shared clock |
| `js/audio.js` | Audio output and delay measurement |
| `js/songs.js` | Synchronised song playback |
| `js/live.js`, `js/capture-worklet.js` | Movie and tab sound |
| `js/youtube.js` | YouTube sync |
| `js/net.js` | Rooms and file transfer |
| `js/store.js`, `js/tags.js` | Saved songs, titles |
| `js/app.js` | Interface and room logic |

Third-party: PeerJS (MIT), qrcode-generator (MIT), Gabarito font (SIL OFL 1.1).
