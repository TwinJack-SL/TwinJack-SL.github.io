// Settings you may want to change when you host this yourself.

// The "introduction" server. It only helps devices find each other by room code.
// Songs never pass through it. null = the free public PeerJS server.
// To run your own (npm i -g peer; peerjs --port 9000):
//   export const PEER_SERVER = { host: 'peer.example.com', port: 443, path: '/', secure: true };
export const PEER_SERVER = null;

// Optional extra STUN/TURN servers. null = PeerJS defaults.
export const ICE_SERVERS = null;

export const MAX_DEVICES = 8;
export const MAX_SONG_MB = 80;       // bigger audio files: open them as a movie instead
export const MAX_SONG_MINUTES = 15;  // whole songs are decoded into memory
export const MAX_ITEMS = 300;
