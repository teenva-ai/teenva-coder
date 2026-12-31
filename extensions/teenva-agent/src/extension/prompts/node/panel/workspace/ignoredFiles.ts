/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../util/vs/base/common/network';
import { basename, extname } from '../../../../../util/vs/base/common/resources';
import { URI } from '../../../../../util/vs/base/common/uri';

/**
 * List of file extension we know for sure that we should not index.
 */
const EXCLUDE_EXTENSIONS = new Set([
	// Images
	'jpg', 'jpeg', 'jpe',
	'png',
	'gif',
	'bmp',
	'tif', 'tiff',
	'tga',
	'ico', 'icns', 'xpm',
	'webp',
	'svg', 'eps',
	'heif', 'heic',
	'raw', 'arw', 'cr2', 'cr3', 'nef', 'nrw', 'orf', 'raf', 'rw2', 'rwl', 'pef', 'srw', 'x3f', 'erf', 'kdc', '3fr', 'mef', 'mrw', 'iiq', 'gpr', 'dng', // raw formats

	// Video
	'mp4', 'm4v',
	'mkv',
	'webm',
	'mov',
	'avi',
	'wmv',
	'flv',

	// Audio
	'mp3',
	'wav',
	'm4a',
	'flac',
	'ogg',
	'wma',
	'weba',
	'aac',
	'pcm',

	// Compressed
	'7z',
	'bz2',
	'gz', 'gz_', 'tgz',
	'rar',
	'tar',
	'xz',
	'zip', 'vsix',
	'iso',
	'img',
	'pkg',

	// Fonts
	'woff', 'woff2',
	'otf',
	'ttf',
	'eot',

	// 3d formats
	'obj',
	'fbx',
	'stl',
	'3ds',
	'dae',
	'blend',
	'ply',
	'glb', 'gltf',
	'max',
	'c4d',
	'ma', 'mb',
	'pcd',

	// Documents
	'pdf', 'ai', 'ps', 'eps', 'indd', // PDF and related formats
	'doc', 'docx', // Word
	'xls', 'xlsx', // Excel
	'ppt', 'pptx', // PowerPoint
	'odt', 'ods', 'odp', // OpenDocument formats
	'rtf', // Rich Text Format
	'psd',
	'pbix', // PowerBI

	// Others
	'temp', 'tmp',
	'exe',
	'db', 'db-wal', 'db-shm', 'sqlite', // SQLite
	'parquet',
	'bin', 'dat', 'data', 'hex', 'cache', 'sum', 'hash',
	'wasm',
	'pdb', 'idb', 'sym',
	'coverage',
	'testlog',
	'git', 'pack', 'pack_', // git
	'lock',
	'log', 'trace', 'tlog',
	'snap',
	'msi',
	'deb',
	'vsidx', 'suo', // VS
	'xcuserstate', // XCode
	'download',
	'map', 'tsbuildinfo', 'jsbundle', // JS/TS
	'dll', 'dll.config', 'dylib', 'so', 'a', 'o', 'lib', 'out', 'elf', // C++
	'nupkg', 'winmd', // C#
	'pyc', 'pkl', 'pickle', 'pyd', // Python
	'rlib', 'rmeta', // Rust
	'dill', // Dart
	'jar', 'class', 'ear', 'war', // Java
	'apk', 'dex', // Android
	'phar', // PHP

	// Certificates and private keys (security sensitive)
	'pfx', 'p12', // PKCS#12 files
	'pem', 'crt', 'cer', // Certificate files
	'key', 'priv', // Private key files
	'jks', 'keystore', // Java keystore files
	'csr', // Certificate signing requests
]);

const EXCLUDED_FOLDERS = [
	'out',
	'dist',
	'.git',
	'.svn',
	'.hg',
	'.yarn',

	'foo.asar',
	'.vscode-test',

	// JS/TS build outputs
	'node_modules',
	'bower_components',
	'.next',
	'.npm',
	'.nuxt',
	'.turbo',
	'.parcel-cache',

	// Python
	'__pycache__',
	'venv',
	'.venv',

	'.mypy_cache',
	'.pytest_cache',
	'.ruff_cache',
	'.tox',

	// Other
	'Pods',
	'.gradle',
	'.terraform',
	'.nyc_output',
];

const EXCLUDED_FILES = [
	'.ds_store',
	'thumbs.db',
	'package-lock.json',
	'yarn.lock',
	'.cache',
];

/**
 * List of file schemes we should never index, even if they are open in the workspace.
 */
const EXCLUDED_SCHEMES = [
	Schemas.vscode,
	Schemas.vscodeUserData,
	'output',
	Schemas.inMemory,
	Schemas.internal,
	Schemas.vscodeChatCodeBlock,
	Schemas.vscodeChatCodeCompareBlock,
	Schemas.chatEditingModel,
	Schemas.chatEditingSnapshotScheme,
	'git',
	Schemas.vscodeSourceControl,
];

export function shouldAlwaysIgnoreFile(resource: URI): boolean {
	if (EXCLUDED_SCHEMES.includes(resource.scheme)) {
		return true;
	}

	// Ignore some common filenames
	if (EXCLUDED_FILES.includes(basename(resource).toLowerCase())) {
		return true;
	}

	// Ignore some common folders like node_modules
	const parts = resource.fsPath.toLowerCase().split(/[/\\]/g);
	if (parts.some(part => EXCLUDED_FOLDERS.includes(part))) {
		return true;
	}

	// Ignore some common extensions
	const normalizedExt = extname(resource).replace(/\./, '').toLowerCase();
	if (EXCLUDE_EXTENSIONS.has(normalizedExt)) {
		return true;
	}

	return false;
}
