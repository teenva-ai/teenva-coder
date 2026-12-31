/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../util/vs/base/common/event';
import { IDisposable } from '../../../util/vs/base/common/lifecycle';
import { URI } from '../../../util/vs/base/common/uri';
import { IAuthenticationService } from '../../authentication/common/authentication';
import { IFileSystemService, isFileNotFoundError } from '../../filesystem/common/fileSystemService';
import { ILogService } from '../../log/common/logService';
import { IWorkspaceService } from '../../workspace/common/workspaceService';
import { IIgnoreService } from '../common/ignoreService';
import { IgnoreFile } from './ignoreFile';

export const COPILOT_IGNORE_FILE_NAME = '.copilotignore';

/** How long a failed workspace scan is remembered before the next enforcement retries it. */
const INIT_RETRY_INTERVAL_MS = 5_000;

export class BaseIgnoreService implements IIgnoreService {

	declare readonly _serviceBrand: undefined;

	private readonly _copilotIgnoreFiles = new IgnoreFile();
	private _copilotIgnoreEnabled = false;
	private _disposed = false;
	private readonly _onDidChangeCopilotIgnoreEnablement = new Emitter<boolean>();

	protected _disposables: IDisposable[] = [];
	protected onDidChangeCopilotIgnoreEnablement = this._onDidChangeCopilotIgnoreEnablement.event;

	constructor(

		private readonly _logService: ILogService,
		private readonly _authService: IAuthenticationService,
		private readonly _workspaceService: IWorkspaceService,
		private readonly fs: IFileSystemService,
		// Injectable so tests can exercise the failed scan retry without waiting on the wall clock.
		private readonly _now: () => number = Date.now,
	) {
		this._disposables.push(this._onDidChangeCopilotIgnoreEnablement);
		this._disposables.push(this._authService.onDidCopilotTokenChange(() => this.syncEnablement()));
		// The token can already be present when this service is created, and no further change event
		// is due until the next refresh.
		this.syncEnablement();
	}

	/**
	 * Brings enablement in line with the current Copilot token.
	 * Called on every decision because an earlier token listener could otherwise ask about a file first.
	 */
	private syncEnablement(): void {
		if (this._disposed) {
			return;
		}
		const copilotIgnoreEnabled = this._authService.copilotToken?.isCopilotIgnoreEnabled() ?? false;
		if (this._copilotIgnoreEnabled !== copilotIgnoreEnabled) {
			this._onDidChangeCopilotIgnoreEnablement.fire(copilotIgnoreEnabled);
		}
		this._copilotIgnoreEnabled = copilotIgnoreEnabled;
	}

	dispose(): void {
		this._disposed = true;
		this._disposables.forEach(d => d.dispose());
		this._disposables = [];
	}

	get isEnabled(): boolean {
		return this._copilotIgnoreEnabled;
	}

	public async isCopilotIgnored(file: URI): Promise<boolean> {
		this.syncEnablement();
		if (!this._copilotIgnoreEnabled) {
			return false;
		}
		// Local ignore files are read asynchronously, and answering before that read finishes would
		// report every file as allowed for the whole of extension startup.
		await this.init();
		return this._copilotIgnoreFiles.isIgnored(file);
	}


	async asMinimatchPattern(): Promise<string | undefined> {
		this.syncEnablement();
		if (!this._copilotIgnoreEnabled) {
			return;
		}
		await this.init();
		const allall = this._copilotIgnoreFiles.asMinimatchPatterns();
		if (allall.length === 0) {
			return undefined;
		} else if (allall.length === 1) {
			return allall[0];
		} else {
			return `{${allall.join(',')}}`;
		}
	}

	private _init: Promise<void> | undefined;
	private _initFailedAt: number | undefined;

	public init(): Promise<void> {
		// Enforcement decisions arrive once per search result, so retrying a failed scan on each one
		// would turn a failing workspace into a stall.
		if (this._initFailedAt !== undefined && this._now() - this._initFailedAt >= INIT_RETRY_INTERVAL_MS) {
			this._initFailedAt = undefined;
			this._init = undefined;
		}
		this._init ??= (async () => {
			let failed = false;
			for (const folder of this._workspaceService.getWorkspaceFolders()) {
				try {
					await this.addWorkspace(folder);
				} catch (err) {
					// Enforcement awaits this promise, so one unreadable folder must not reject it
					// and take every later ignore check down with it.
					failed = true;
					this._logService.error(`Failed to read ignore files in ${folder.toString()}: ${err}`);
				}
			}
			// Remembering a failed scan forever would leave the local ignore rules empty, and so
			// unenforced, for the rest of the session.
			this._initFailedAt = failed ? this._now() : undefined;
		})();
		return this._init;
	}

	protected trackIgnoreFile(workspaceRoot: URI | undefined, ignoreFile: URI, contents: string) {
		// Check if the ignore file is a copilotignore file
		if (ignoreFile.path.endsWith(COPILOT_IGNORE_FILE_NAME)) {
			this._copilotIgnoreFiles.setIgnoreFile(workspaceRoot, ignoreFile, contents);
		}
		return;
	}

	protected removeIgnoreFile(ignoreFile: URI) {
		// Check if the ignore file is a copilotignore file
		if (ignoreFile.path.endsWith(COPILOT_IGNORE_FILE_NAME)) {
			this._copilotIgnoreFiles.removeIgnoreFile(ignoreFile);
		}
		return;
	}

	protected removeWorkspace(workspace: URI) {
		this._copilotIgnoreFiles.removeWorkspace(workspace);
	}

	protected isIgnoreFile(fileUri: URI) {
		// Check if the file is a copilotignore file
		if (fileUri.path.endsWith(COPILOT_IGNORE_FILE_NAME)) {
			return true;
		}
		return false;
	}

	protected async addWorkspace(workspaceUri: URI) {
		if (workspaceUri.scheme !== 'file') {
			return;
		}

		// Only the folder root is honored, so read it directly: a workspace search would enumerate
		// the whole tree just to find this one file.
		const ignoreFile = URI.joinPath(workspaceUri, COPILOT_IGNORE_FILE_NAME);
		let contents: Uint8Array;
		try {
			contents = await this.fs.readFile(ignoreFile);
		} catch (err) {
			// A folder without an ignore file has been fully scanned, so it must not count as a
			// failure that keeps retrying.
			if (isFileNotFoundError(err)) {
				return;
			}
			throw err;
		}
		this.trackIgnoreFile(workspaceUri, ignoreFile, new TextDecoder().decode(contents));
	}
}
