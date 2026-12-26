import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runTool } from '../src/run-tool.js';

function fakeSpawn(code, text) {
  return () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    setImmediate(() => {
      child.stdout.write(text);
      setImmediate(() => child.emit('close', code));
    });
    return child;
  };
}

test('returns what the tool prints', async () => {
  assert.equal(String(await runTool('pdfinfo', Buffer.from('x'), { spawn: fakeSpawn(0, 'Pages: 2') })), 'Pages: 2');
});

test('reports a failing tool', async () => {
  await assert.rejects(runTool('pdfinfo', Buffer.from('x'), { spawn: fakeSpawn(3, '') }), /exited with 3/);
});
