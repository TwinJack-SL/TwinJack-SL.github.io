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
- **Finding the room:** the public PeerJS server introduces devices by room code. It needs internet and never sees your songs. If a direct connection fails, PeerJS's relay may carry the encrypted traffic. Use your own server by editing `js/config.js`.
- **Songs:** the file is copied to every device, checked by SHA-256, then started against a shared clock. Drift is corrected continuously.
- **Movies:** picture on the host, sound sent live to everyone. The sound is read half a second ahead, so nobody hears it late.
- **YouTube:** each device runs YouTube's own player, and the others follow the host's position.
- **Browser tab:** Chrome or Edge on a computer only.

## Limits set by phones and browsers

- Bluetooth can't carry the sound between phones from a web app.
- Sound from Spotify, Apple Music, Netflix and other apps can't be captured by a web page on a phone.
- Keep the app on screen. An iPhone pauses web audio when it locks.
- Movies are started by the person who opened the room.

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
