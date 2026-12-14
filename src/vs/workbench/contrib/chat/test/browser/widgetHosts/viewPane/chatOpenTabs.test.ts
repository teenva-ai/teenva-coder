/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { ChatOpenTabsModel, defaultNewChatTabTitle } from '../../../../browser/widgetHosts/viewPane/chatOpenTabs.js';

suite('ChatOpenTabsModel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function uri(id: string): URI {
		return URI.parse(`local-chat://session/${id}`);
	}

	test('opens tabs, sets active, and updates titles', () => {
		const model = store.add(new ChatOpenTabsModel());
		const a = uri('a');
		const b = uri('b');

		assert.strictEqual(model.open(a, 'First'), true);
		assert.strictEqual(model.open(b, 'Second'), true);
		assert.strictEqual(model.open(a), false);
		assert.deepStrictEqual(model.tabs.map(t => t.title), ['First', 'Second']);
		assert.strictEqual(model.activeSessionResource?.toString(), a.toString());

		model.setTitle(a, 'Renamed');
		assert.strictEqual(model.getTitle(a), 'Renamed');
		model.setTitle(a, '   ');
		assert.strictEqual(model.getTitle(a), defaultNewChatTabTitle());
	});

	test('close activates a neighbor and clears when empty', () => {
		const model = store.add(new ChatOpenTabsModel());
		const a = uri('a');
		const b = uri('b');
		const c = uri('c');
		model.open(a, 'A');
		model.open(b, 'B');
		model.open(c, 'C');

		assert.strictEqual(model.close(c)?.toString(), b.toString());
		assert.strictEqual(model.size, 2);
		assert.strictEqual(model.close(b)?.toString(), a.toString());
		assert.strictEqual(model.close(a), undefined);
		assert.strictEqual(model.size, 0);
		assert.strictEqual(model.activeSessionResource, undefined);
	});

	test('replaceSession keeps slot and active state', () => {
		const model = store.add(new ChatOpenTabsModel());
		const draft = uri('draft');
		const committed = uri('committed');
		model.open(draft, 'Draft');
		model.replaceSession(draft, committed, 'Committed');
		assert.strictEqual(model.size, 1);
		assert.ok(model.has(committed));
		assert.ok(!model.has(draft));
		assert.strictEqual(model.activeSessionResource?.toString(), committed.toString());
		assert.strictEqual(model.getTitle(committed), 'Committed');
	});

	test('toState and restore round-trip', () => {
		const model = store.add(new ChatOpenTabsModel());
		const a = uri('a');
		const b = uri('b');
		model.open(a, 'A');
		model.open(b, 'B');
		model.setActive(a);

		const restored = store.add(new ChatOpenTabsModel());
		restored.restore(model.toState(), resource => resource.path.endsWith('a') ? 'A' : 'B');
		assert.strictEqual(restored.size, 2);
		assert.strictEqual(restored.activeSessionResource?.toString(), a.toString());
		assert.deepStrictEqual(restored.tabs.map(t => t.title), ['A', 'B']);
	});
});
