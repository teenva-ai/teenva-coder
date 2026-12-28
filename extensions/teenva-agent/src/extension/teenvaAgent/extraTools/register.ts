/**
 * T4.5: Copilot has no local pull-request tool. githubRepo and githubTextSearch are remote search.
 * The registered tool is create_pull_request (approval-gated, does not push). See createPullRequestTool.ts.
 * failing_checks lists only failing GitHub checks. It is read-only and does not ask for approval.
 * ui_lint and find_components (uiTools.ts) are read-only too and stay available in ask and plan mode.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../customAgents';
import './webSearchTool';
import './ocrImageTool';
import './transcribeAudioTool';
import './speakTool';
import './bestOfNTool';
import './createPullRequestTool';
import './failingChecksTool';
import './codeIntelTools';
import './exploreCodeTool';
import './knowledgeTool';
import './uiTools';
