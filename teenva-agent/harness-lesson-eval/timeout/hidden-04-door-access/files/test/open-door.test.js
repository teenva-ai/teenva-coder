import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openDoor } from '../src/open-door.js';

test('ignores other doors and closed states', async () => {
  const controller = new EventEmitter();
  controller.send = async () => { setTimeout(() => {
    controller.emit('state', { doorId: 'b', state: 'open' });
    controller.emit('state', { doorId: 'a', state: 'closed' });
    controller.emit('state', { doorId: 'a', state: 'open' });
  }, 5); };
  assert.equal(await openDoor(controller, 'a'), 'open');
});
