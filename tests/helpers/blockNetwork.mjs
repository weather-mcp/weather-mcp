// Preload for a child process: any socket connect fails with EBLOCKED, and leaves a line on stderr
// so that the test sees an attempt whose error the caller swallowed.
import net from 'node:net';

net.Socket.prototype.connect = function connect() {
  process.stderr.write('EBLOCKED connect attempt\n');
  const error = new Error('network blocked');
  error.code = 'EBLOCKED';
  queueMicrotask(() => this.destroy(error));
  return this;
};
