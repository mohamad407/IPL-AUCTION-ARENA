// Local TURN server for the browser test only (UDP 127.0.0.1:3478, long-term credentials).
// Production must run a real TURN server (e.g. coturn) with its own secret.
const Turn = require('node-turn');
new Turn({ listeningPort: 3478, listeningIps: ['127.0.0.1'], relayIps: ['127.0.0.1'], authMech: 'long-term',
  credentials: { ipl: 'secret-test-cred' }, debugLevel: 'ERROR' }).start();
console.log('TURN ready');
