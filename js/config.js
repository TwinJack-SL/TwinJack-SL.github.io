// Settings you may want to change when you host this yourself.

// The "introduction" server. It only helps devices find each other by room code.
// Songs never pass through it. null = the free public PeerJS server.
// To run your own (npm i -g peer; peerjs --port 9000):
//   export const PEER_SERVER = { host: 'peer.example.com', port: 443, path: '/', secure: true };
export const PEER_SERVER = null;

// STUN/TURN servers that help phones reach each other. null = a built-in list of
// free public servers. Free relays can be slow or busy. For a dependable relay,
// make a free account at metered.ca (TURN server), and put its
// "credentials API" link here, e.g.
//   'https://YOUR-APP.metered.live/api/v1/turn/credentials?apiKey=YOUR_KEY'
export const ICE_SERVERS = null;
export const TURN_CREDENTIALS_URL = null;

export const MAX_DEVICES = 8;
export const MAX_SONG_MB = 80;       // bigger audio files: open them as a movie instead
export const MAX_SONG_MINUTES = 15;  // whole songs are decoded into memory
export const MAX_ITEMS = 300;
