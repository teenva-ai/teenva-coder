import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMail } from '../src/mails.js';
import { formatDay } from '../src/helpers/dates.js';

test('formats a day', () => {
	assert.equal(formatDay('2026-05-09'), '9/5');
});

test('builds the invoice mail', () => {
	const mail = buildMail('invoice', { number: 12, created: '2026-05-01', due: '2026-05-09' });
	assert.equal(mail.body, 'Invoice 12 of 1 May 2026\nDue on 9/5');
});
