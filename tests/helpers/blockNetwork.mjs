// Preload for a child process: any socket connect fails with EBLOCKED.
import net from 'node:net';

net.Socket.prototype.connect = function connect() {
  const error = new Error('network blocked');
  error.code = 'EBLOCKED';
  queueMicrotask(() => this.destroy(error));
  return this;
};
