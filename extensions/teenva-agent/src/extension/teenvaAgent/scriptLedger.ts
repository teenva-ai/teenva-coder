/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ScriptLedger } from '../../../../../teenva-agent/src/script-ledger.ts';

/**
 * Scripts the model wrote, shared by the editor loop (which records them) and the terminal guard (which
 * judges a run). One ledger for the extension host. It is bounded (64 entries, 200 KB each) and holds text
 * only in memory.
 */
export const sessionScriptLedger = new ScriptLedger();
