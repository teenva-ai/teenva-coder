import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const { stampContract } = await import('./src/contracts.js');
const seen = [];
const timers = { setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 25); }, clearTimeout };
const spawn = () => {
  const child = Object.assign(new EventEmitter(), { pid: 1, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const got = [];
  child.stdin.on('data', c => got.push(c));
  child.stdin.on('end', () => {
    child.stdout.on('end', () => { child.emit('exit', 0, null); child.emit('close', 0, null); });
    child.stdout.end(Buffer.concat([Buffer.from('S:'), ...got]));
  });
  return child;
};
for (const size of [2107, 300000]) {
  const written = {};
  const files = { read: async () => Buffer.alloc(size, 'p'), write: async (p, b) => { written[p] = b; } };
  const out = await stampContract({ id: 'c1', path: 'a/c1.pdf' }, files, { spawn, timers });
  assert.equal(out.bytes, size + 2);
  assert.equal(written['a/c1.signed.pdf'].length, size + 2);
}
assert.ok(seen.every(ms => ms <= 10000), 'limit was raised');
process.exit(0);
