/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { suite, test } from 'node:test';
import { entitlementsForAdhocSign, retryOnTransientSignError } from '../../darwin/sign.ts';

function codesignError(stderr: string): Error {
	return new Error(`Command failed: codesign --sign ABC --force --timestamp --options runtime locale.pak\nlocale.pak: ${stderr}`);
}

async function sign(failures: Error[], maxAttempts: number): Promise<{ attempts: number; result?: string; error?: string }> {
	let attempts = 0;
	try {
		const result = await retryOnTransientSignError(async () => {
			const failure = failures[attempts++];
			if (failure) {
				throw failure;
			}
			return 'signed';
		}, maxAttempts, 0);
		return { attempts, result };
	} catch (error) {
		return { attempts, error: (error as Error).message.split('\n')[1] };
	}
}

suite('darwin sign', () => {
	test('retries keychain and timestamp service errors until signing succeeds', async () => {
		assert.deepStrictEqual(await sign([
			codesignError('The specified item could not be found in the keychain.'),
			codesignError('A timestamp was expected but was not found.'),
			codesignError('The timestamp service is not available.'),
		], 5), { attempts: 4, result: 'signed' });
	});

	test('does not retry other signing errors', async () => {
		assert.deepStrictEqual(await sign([
			codesignError('code object is not signed at all'),
		], 5), { attempts: 1, error: 'locale.pak: code object is not signed at all' });
	});

	test('adhoc entitlements allow the Electron framework to load', () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'teenva-entitlements-'));
		const source = path.join(directory, 'app-entitlements.plist');
		fs.writeFileSync(source, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
\t<key>com.apple.security.cs.allow-jit</key>
\t<true/>
</dict></plist>
`);
		const signed = entitlementsForAdhocSign(source, directory);
		entitlementsForAdhocSign(signed, directory);
		const plist = fs.readFileSync(signed, 'utf8');
		const matches = plist.match(/com\.apple\.security\.cs\.disable-library-validation/g);
		assert.deepStrictEqual(matches, ['com.apple.security.cs.disable-library-validation']);
	});

	test('gives up after the maximum number of attempts', async () => {
		const timestampError = codesignError('A timestamp was expected but was not found.');
		assert.deepStrictEqual(await sign([timestampError, timestampError, timestampError], 3), { attempts: 3, error: 'locale.pak: A timestamp was expected but was not found.' });
	});
});
