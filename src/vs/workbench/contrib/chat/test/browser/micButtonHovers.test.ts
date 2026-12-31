/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { DEFAULT_LOCAL_TRANSCRIPTION_MODEL } from '../../../../../platform/localTranscription/common/localTranscription.js';
import { DICTATION_MODEL_SETTING } from '../../browser/speechToText/chatSpeechToTextService.js';
import { getDictationDownloadHoverMarkdown } from '../../browser/speechToText/dictationDownloadRing.js';
import { getDictationHoverMarkdown } from '../../browser/speechToText/micButtonHovers.js';

suite('MicButtonHovers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses user-facing names for supported dictation models', () => {
		const onDevice = new TestConfigurationService({ [DICTATION_MODEL_SETTING]: DEFAULT_LOCAL_TRANSCRIPTION_MODEL });

		assert.strictEqual(
			getDictationHoverMarkdown('Dictate', onDevice).value,
			'**Dictate**\n\nTypes what you say into the input. Transcribes on-device with the Nemotron 3.5 ASR multilingual model.',
		);
	});

	test('describes the model download while dictation is preparing', () => {
		assert.strictEqual(getDictationDownloadHoverMarkdown().value, '**Downloading local model**\n\nThis happens only the first time you dictate. Click to cancel.');
	});
});
