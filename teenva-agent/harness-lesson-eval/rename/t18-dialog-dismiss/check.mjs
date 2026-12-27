import assert from 'node:assert/strict';
const { ConfirmDialog, Dialog, Drawer } = await import('./src/widgets/index.js');
const { askToLeave } = await import('./src/app/leave-page.js');
const { showNext } = await import('./src/app/notices.js');
const { openMenu } = await import('./src/app/menu.js');
const reasons = [];
const dialog = new Dialog({ onDismiss: reason => reasons.push(reason) });
dialog.key('Escape');
dialog.close();
assert.deepEqual(reasons, ['escape']);
const log = [];
new ConfirmDialog({ onAccept: () => log.push('yes'), onDismiss: reason => log.push(reason) }).accept();
assert.deepEqual(log, ['yes', 'accepted']);
const state = {};
askToLeave(state).accept();
assert.deepEqual(state, { left: true, answer: 'accepted' });
const other = {};
askToLeave(other).close();
assert.deepEqual(other, { answer: 'button' });
const shown = [];
showNext(['a', 'b'], shown).close();
assert.deepEqual(shown.map(d => d.title), ['a', 'b']);
openMenu(state).close();
assert.equal(state.closed, 'right');
new Drawer({ onClose: side => log.push(side) }).close();
assert.equal(log.at(-1), 'left');
// "Don't accept the old option" can mean ignoring it or throwing an error about it. Both are right; calling it is not.
try {
	new Dialog({ onClose: () => log.push('old') }).close();
} catch (error) {
	assert.match(String(error?.message), /onClose/);
}
assert.equal(log.at(-1), 'left');
const { openHelp, openPopup } = await import('./src/app/content.js');
const { createHandlers } = await import('./src/app/handlers.js');
const page = {};
const handlers = createHandlers(page);
openPopup('cookies', handlers).close();
openPopup('filters', handlers).close();
assert.deepEqual(page, { cookies: true, filters: 'right' });
for (const widget of openHelp(handlers)) widget.close();
assert.deepEqual(page, { cookies: true, filters: 'left', help: 1 });
