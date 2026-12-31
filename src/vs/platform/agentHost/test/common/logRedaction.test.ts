/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { hasSignedUrlParameter, hasUrlUserinfo, originsOnlyForLog, redactSecretsInText } from '../../common/logRedaction.js';

suite('logRedaction', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('signed-URL parameters are found in plain, percent-encoded, nested and parsed forms; benign queries are not', () => {
		const cases = {
			plain: 'https://example.com/license?si=policy&sig=SECRET',
			encodedName: 'https://example.com/license?si=policy&%73ig=SECRET',
			encodedEquals: 'https://example.com/license?si=policy&sig%3DSECRET',
			nestedEncoding: 'https://example.com/license?%2573ig=SECRET',
			tripleEncoding: 'https://example.com/license?%252573ig=SECRET',
			upperCaseName: 'https://example.com/license?SIG=SECRET',
			encodedUpperCase: 'https://example.com/license?%53%49%47=SECRET',
			encodedQuery: 'https://example.com/blob%3Fsig%3DSECRET',
			relative: 'model.gguf?se=2030-01-01&sig=SECRET',
			bareVersion: '5?sv=2021&sig=SECRET',
			malformedEscape: 'https://example.com/license?%zz=1&%73ig=SECRET%',
			benignQuery: 'https://example.com/license?view=full',
			benignText: 'Example Flash 1.0',
			benignPercent: '100% local, 50%-off',
			benignWord: 'first=1&design=2',
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(cases).map(([name, text]) => [name, hasSignedUrlParameter(text)])), {
			plain: true,
			encodedName: true,
			encodedEquals: true,
			nestedEncoding: true,
			tripleEncoding: true,
			upperCaseName: true,
			encodedUpperCase: true,
			encodedQuery: true,
			relative: true,
			bareVersion: true,
			malformedEscape: true,
			benignQuery: false,
			benignText: false,
			benignPercent: false,
			benignWord: false,
		});
	});

	test('redaction removes encoded credentials and userinfo, and leaves benign text alone', () => {
		const texts = [
			'license https://example.com/license?si=policy&%73ig=SECRET',
			'name model?si=policy&%73ig=SECRET.gguf',
			'version 5%26sig%3DSECRET',
			'proxy https://user:SECRET@proxy.example.com/path',
			'proxy https%3A%2F%2Fuser%3ASECRET%40proxy.example.com',
			'size 100% of 2 GB',
		];
		const redacted = texts.map(text => redactSecretsInText(text));
		assert.deepStrictEqual({
			redacted,
			leaks: redacted.filter(text => text.includes('SECRET')),
			origins: originsOnlyForLog('ProxyResolver#resolveProxy https://acct.blob.core.windows.net/models/MAI-Code/5/MAI.gguf?sv=2024&sig=SECRET DIRECT; proxy http://user:SECRET@proxy.example.com:8080/x'),
		}, {
			redacted: [
				'license https://example.com/license?<redacted>',
				'name model?si=policy&<redacted>',
				'version <redacted>',
				'proxy https://<redacted>@proxy.example.com/path',
				'proxy <redacted>',
				'size 100% of 2 GB',
			],
			leaks: [],
			origins: 'ProxyResolver#resolveProxy https://acct.blob.core.windows.net DIRECT; proxy http://proxy.example.com:8080',
		});
	});

	test('hasUrlUserinfo finds userinfo in URLs', () => {
		assert.deepStrictEqual({ userinfo: hasUrlUserinfo('see https://user:pw@host/x'), noUserinfo: hasUrlUserinfo('mail me@example.com, see https://host/x@y') }, { userinfo: true, noUserinfo: false });
	});
});
