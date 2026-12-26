import assert from 'node:assert/strict';
const dates = await import('./src/helpers/dates.js');
const { buildMail } = await import('./src/mails.js');
const { renderText } = await import('./src/render.js');
assert.equal(dates.formatDay('2026-05-09'), '9/5');
assert.equal(dates.shortDateTime('2026-05-09T08:30'), '9/5 08:30');
assert.ok(!('shortDate' in dates));
assert.equal(renderText('{{ formatDay d }}', { d: '2026-05-09' }), '9/5');
assert.equal(renderText('{{ shortDate d }}', { d: '2026-05-09' }), '');
assert.equal(buildMail('invoice', { number: 1, created: '2026-05-01', due: '2026-05-09' }).body, 'Invoice 1 of 1 May 2026\nDue on 9/5');
assert.deepEqual(buildMail('reminder', { number: 1, due: '2026-05-09', contacted: '2026-06-01T10:15' }), {
	subject: 'Please pay until 9/5', body: 'Invoice 1 was due on 9/5.\nLast contact: 1/6 10:15' });
assert.equal(buildMail('booking', { hotel: 'x', guest: 'Bo', arrival: '2026-07-01', departure: '2026-07-04' }).body,
	'Dear Bo, we expect you: 1/7 - 4/7\nCancel before 1 July 2026 - 1 July 2026');
const { brokenExamples } = await import('./src/docs/examples.js');
assert.deepEqual(brokenExamples(), []);
