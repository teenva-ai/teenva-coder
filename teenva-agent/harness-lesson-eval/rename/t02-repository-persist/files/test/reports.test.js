import test from 'node:test';
import assert from 'node:assert/strict';
import { ReportExporter } from '../src/reports/exporter.js';

test('exports rows', () => {
	const exporter = new ReportExporter();
	exporter.save('x', [{ a: 1, b: 2 }]);
	assert.equal(exporter.saved.x, '1,2');
});
