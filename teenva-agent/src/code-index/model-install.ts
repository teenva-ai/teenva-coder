/**
 * First-use download and install of Scavenge 270M and ONNX Runtime.
 * Files land in ~/.teenvacoder/models. Tests inject fetch, disk and roots.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, copyFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
	MODEL_FILES,
	ONNXRUNTIME_VERSION,
	SCAVENGE_MODEL_VERSION,
	SELF_TEST,
	downloadBytes,
	runtimeFiles,
	runtimeKey,
	teenvaModelUrl,
	type ManifestFile,
} from './model-manifest.ts';
import { cosine } from './embed-math.ts';

export interface InstallProgress {
	received: number;
	total: number;
	file: string;
}

export interface SharedInstallProgress extends InstallProgress {
	phase: 'downloading' | 'checking';
	updatedAt: number;
}

export interface InstallOptions {
	enabled?: boolean;
	home?: string;
	platform?: NodeJS.Platform;
	arch?: string;
	serverBase?: string;
	fetchImpl?: typeof fetch;
	freeBytes?: number;
	onProgress?: (progress: InstallProgress) => void;
	signal?: AbortSignal;
	/** Test override. Production uses the pinned manifest. */
	modelFiles?: readonly ManifestFile[];
	runtimeFiles?: readonly ManifestFile[];
	/** Optional self-test after checksums. Tests inject a fake embedder. */
	embedSelfTest?: (texts: string[]) => Promise<number[][]>;
}

export interface InstallResult {
	ok: boolean;
	reason?: string;
	modelDir?: string;
	runtimeDir?: string;
}

export function modelsRoot(home = os.homedir()): string {
	return path.join(home, '.teenvacoder', 'models');
}

export function modelDir(home = os.homedir()): string {
	return path.join(modelsRoot(home), 'scavenge-270m', SCAVENGE_MODEL_VERSION);
}

export function runtimeDir(home = os.homedir()): string {
	return path.join(modelsRoot(home), 'onnxruntime', ONNXRUNTIME_VERSION);
}

export function platformSupported(platform: string = process.platform, arch: string = process.arch): boolean {
	return runtimeKey(platform, arch) !== undefined;
}

export async function modelInstalled(home = os.homedir(), files: readonly ManifestFile[] = MODEL_FILES): Promise<boolean> {
	return sizesMatch(modelDir(home), files);
}

export async function runtimeInstalled(home = os.homedir(), platform: string = process.platform, arch: string = process.arch, files?: readonly ManifestFile[]): Promise<boolean> {
	return sizesMatch(runtimeDir(home), files ?? runtimeFiles(platform, arch));
}

export async function installModel(options: InstallOptions = {}): Promise<InstallResult> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const home = options.home ?? os.homedir();
	if (options.enabled === false) {
		return { ok: false, reason: 'off' };
	}
	if (!platformSupported(platform, arch)) {
		return { ok: false, reason: 'unsupported' };
	}
	const modelFiles = options.modelFiles ?? MODEL_FILES;
	const nativeFiles = options.runtimeFiles ?? runtimeFiles(platform, arch);
	const total = options.modelFiles || options.runtimeFiles
		? [...modelFiles, ...nativeFiles].reduce((sum, file) => sum + file.bytes, 0)
		: downloadBytes(platform, arch);
	const free = options.freeBytes ?? await freeDisk(modelsRoot(home));
	if (free < total * 2) {
		return { ok: false, reason: 'disk' };
	}
	await mkdir(modelsRoot(home), { recursive: true });
	const lock = path.join(modelsRoot(home), 'install.lock');
	const held = await takeLock(lock);
	if (!held) {
		return { ok: false, reason: 'busy' };
	}
	const progress = createProgressPublisher(home);
	try {
		if (await modelInstalled(home, modelFiles) && await runtimeInstalled(home, platform, arch, nativeFiles)) {
			return { ok: true, modelDir: modelDir(home), runtimeDir: runtimeDir(home) };
		}
		const staging = await prepareStaging(home);
		let received = 0;
		const report = (file: string) => {
			const snapshot = { received, total, file };
			options.onProgress?.(snapshot);
			progress.publish(snapshot);
		};
		const bump = (file: string, bytes: number) => {
			received = Math.max(0, received + bytes);
			report(file);
		};
		await downloadGroup(modelFiles, path.join(staging, 'model'), 'model', options, bump);
		await downloadGroup(nativeFiles, path.join(staging, 'runtime'), 'runtime', options, bump, runtimeKey(platform, arch));
		report('checking files');
		await verifyGroup(path.join(staging, 'model'), modelFiles);
		await verifyGroup(path.join(staging, 'runtime'), nativeFiles);
		await selfTest(options);
		await replaceDir(path.join(staging, 'model'), modelDir(home));
		await replaceDir(path.join(staging, 'runtime'), runtimeDir(home));
		await rm(staging, { recursive: true, force: true });
		return { ok: true, modelDir: modelDir(home), runtimeDir: runtimeDir(home) };
	} catch (error) {
		if (options.signal?.aborted) {
			return { ok: false, reason: 'cancelled' };
		}
		return { ok: false, reason: error instanceof Error ? error.message : 'download' };
	} finally {
		await progress.close();
		await releaseLock(lock);
	}
}

/** Latest progress written by the window that holds the install lock. */
export async function readInstallProgress(home = os.homedir()): Promise<SharedInstallProgress | undefined> {
	try {
		const parsed = JSON.parse(await readFile(progressFile(home), 'utf8')) as Partial<SharedInstallProgress>;
		if (typeof parsed.received !== 'number' || typeof parsed.total !== 'number' || typeof parsed.file !== 'string') {
			return undefined;
		}
		if (parsed.phase !== 'downloading' && parsed.phase !== 'checking') {
			return undefined;
		}
		return {
			received: parsed.received,
			total: parsed.total,
			file: parsed.file,
			phase: parsed.phase,
			updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
		};
	} catch {
		return undefined;
	}
}

/** True while another process still holds a live install lock. */
export async function installDownloadActive(home = os.homedir()): Promise<boolean> {
	return lockIsLive(path.join(modelsRoot(home), 'install.lock'));
}

function progressFile(home: string): string {
	return path.join(modelsRoot(home), 'install.progress.json');
}

function createProgressPublisher(home: string): { publish(progress: InstallProgress): void; close(): Promise<void> } {
	let latest: SharedInstallProgress | undefined;
	let writing: Promise<void> | undefined;
	let closed = false;
	const flush = async (): Promise<void> => {
		while (latest && !closed) {
			const snapshot = latest;
			latest = undefined;
			await writeSharedProgress(home, snapshot);
			if (latest && !closed) {
				await delay(200);
			}
		}
		writing = undefined;
	};
	return {
		publish(progress) {
			if (closed) {
				return;
			}
			latest = {
				received: progress.received,
				total: progress.total,
				file: progress.file,
				phase: progress.file === 'checking files' ? 'checking' : 'downloading',
				updatedAt: Date.now(),
			};
			writing ??= flush().catch(() => undefined);
		},
		async close() {
			closed = true;
			latest = undefined;
			await writing?.catch(() => undefined);
			await rm(progressFile(home), { force: true });
		},
	};
}

async function writeSharedProgress(home: string, progress: SharedInstallProgress): Promise<void> {
	const file = progressFile(home);
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, JSON.stringify(progress));
	await rename(temp, file);
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

export async function installFromFolder(source: string, home = os.homedir(), modelFiles: readonly ManifestFile[] = MODEL_FILES, nativeFiles?: readonly ManifestFile[]): Promise<InstallResult> {
	const runtime = nativeFiles ?? runtimeFiles();
	try {
		await verifyGroup(source, modelFiles);
		await mkdir(modelsRoot(home), { recursive: true });
		const staging = path.join(modelsRoot(home), `.staging-folder-${process.pid}`);
		await rm(staging, { recursive: true, force: true });
		await copyGroup(source, path.join(staging, 'model'), modelFiles);
		const runtimeSource = (await exists(path.join(source, 'runtime'))) ? path.join(source, 'runtime') : source;
		if (await sizesMatch(runtimeSource, runtime) || await filesPresent(runtimeSource, runtime)) {
			await verifyGroup(runtimeSource, runtime);
			await copyGroup(runtimeSource, path.join(staging, 'runtime'), runtime);
			await replaceDir(path.join(staging, 'runtime'), runtimeDir(home));
		}
		await replaceDir(path.join(staging, 'model'), modelDir(home));
		await rm(staging, { recursive: true, force: true });
		return { ok: true, modelDir: modelDir(home), runtimeDir: runtimeDir(home) };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : 'folder' };
	}
}

export async function removeModel(home = os.homedir()): Promise<void> {
	await rm(modelDir(home), { recursive: true, force: true });
	await rm(runtimeDir(home), { recursive: true, force: true });
}

async function downloadGroup(
	files: readonly ManifestFile[],
	dest: string,
	kind: 'model' | 'runtime',
	options: InstallOptions,
	bump: (file: string, bytes: number) => void,
	platformKey?: string,
): Promise<void> {
	await mkdir(dest, { recursive: true });
	for (const file of files) {
		await downloadOne(file, path.join(dest, file.path), kind, options, platformKey, bytes => bump(file.path, bytes));
	}
}

async function downloadOne(
	file: ManifestFile,
	dest: string,
	kind: 'model' | 'runtime',
	options: InstallOptions,
	platformKey: string | undefined,
	onBytes: (bytes: number) => void,
): Promise<void> {
	await mkdir(path.dirname(dest), { recursive: true });
	if (await fileOk(dest, file)) {
		onBytes(file.bytes);
		return;
	}
	const part = `${dest}.part`;
	const urls = sourcesFor(file, kind, options, platformKey);
	let last = 'download';
	for (const url of urls) {
		for (let attempt = 0; attempt < 2; attempt++) {
			let reported = 0;
			const rewind = () => {
				if (reported > 0) {
					onBytes(-reported);
					reported = 0;
				}
			};
			try {
				await fetchToPart(url, part, file.bytes, options, bytes => {
					const delta = bytes - reported;
					if (delta !== 0) {
						reported = bytes;
						onBytes(delta);
					}
				});
				if (await fileOk(part, file)) {
					await rename(part, dest);
					return;
				}
				rewind();
				await rm(part, { force: true });
				last = 'checksum';
			} catch (error) {
				rewind();
				last = error instanceof Error ? error.message : 'download';
				if (options.signal?.aborted) {
					throw error;
				}
			}
		}
	}
	throw new Error(last);
}

function sourcesFor(file: ManifestFile, kind: 'model' | 'runtime', options: InstallOptions, platformKey?: string): string[] {
	if (!options.serverBase) {
		return [];
	}
	return [teenvaModelUrl(options.serverBase, kind, file, platformKey)];
}

async function fetchToPart(url: string, part: string, expected: number, options: InstallOptions, onBytes?: (received: number) => void): Promise<void> {
	const fetchImpl = options.fetchImpl ?? fetch;
	let start = 0;
	try {
		start = (await stat(part)).size;
	} catch {
		start = 0;
	}
	if (start > expected) {
		await rm(part, { force: true });
		start = 0;
	}
	const headers: Record<string, string> = {};
	if (start > 0) {
		headers.Range = `bytes=${start}-`;
	}
	const response = await fetchImpl(url, { headers, signal: options.signal });
	if (!response.ok && response.status !== 206) {
		throw new Error(`http ${response.status}`);
	}
	if (!response.body) {
		throw new Error('empty');
	}
	let received = start;
	onBytes?.(received);
	const handle = await open(part, start > 0 && response.status === 206 ? 'a' : 'w');
	try {
		const reader = response.body.getReader();
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) {
				break;
			}
			await handle.write(chunk.value);
			received += chunk.value.byteLength;
			onBytes?.(received);
		}
	} finally {
		await handle.close();
	}
}

async function verifyGroup(root: string, files: readonly ManifestFile[]): Promise<void> {
	for (const file of files) {
		const full = path.join(root, file.path);
		if (!(await fileOk(full, file))) {
			throw new Error(`checksum ${file.path}`);
		}
	}
}

async function copyGroup(source: string, dest: string, files: readonly ManifestFile[]): Promise<void> {
	for (const file of files) {
		const from = path.join(source, file.path);
		const to = path.join(dest, file.path);
		await mkdir(path.dirname(to), { recursive: true });
		await copyFile(from, to);
	}
}

async function replaceDir(from: string, to: string): Promise<void> {
	await mkdir(path.dirname(to), { recursive: true });
	await rm(to, { recursive: true, force: true });
	await rename(from, to);
}

async function sizesMatch(root: string, files: readonly ManifestFile[]): Promise<boolean> {
	if (files.length === 0) {
		return false;
	}
	for (const file of files) {
		try {
			const info = await stat(path.join(root, file.path));
			if (info.size !== file.bytes) {
				return false;
			}
		} catch {
			return false;
		}
	}
	return true;
}

async function filesPresent(root: string, files: readonly ManifestFile[]): Promise<boolean> {
	for (const file of files) {
		try {
			await stat(path.join(root, file.path));
		} catch {
			return false;
		}
	}
	return files.length > 0;
}

async function fileOk(file: string, expected: ManifestFile): Promise<boolean> {
	try {
		const info = await stat(file);
		if (info.size !== expected.bytes) {
			return false;
		}
		return (await sha256File(file)) === expected.sha256;
	} catch {
		return false;
	}
}

async function sha256File(file: string): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(createReadStream(file), hash);
	return hash.digest('hex');
}

async function freeDisk(dir: string): Promise<number> {
	try {
		await mkdir(dir, { recursive: true });
		const info = await statfs(dir);
		return Number(info.bavail) * Number(info.bsize);
	} catch {
		return Number.MAX_SAFE_INTEGER;
	}
}

async function takeLock(file: string): Promise<boolean> {
	try {
		const handle = await open(file, 'wx');
		await handle.writeFile(String(process.pid));
		await handle.close();
		return true;
	} catch {
		if (await lockIsLive(file)) {
			return false;
		}
		await rm(file, { force: true });
		try {
			const handle = await open(file, 'wx');
			await handle.writeFile(String(process.pid));
			await handle.close();
			return true;
		} catch {
			return false;
		}
	}
}

async function lockIsLive(file: string): Promise<boolean> {
	try {
		const pid = Number((await readFile(file, 'utf8')).trim());
		if (Number.isInteger(pid) && pid > 0) {
			return processAlive(pid);
		}
		const age = Date.now() - (await stat(file)).mtimeMs;
		return age <= 30 * 60_000;
	} catch {
		return false;
	}
}

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** One staging folder, so a stopped download can continue instead of starting over. */
async function prepareStaging(home: string): Promise<string> {
	const root = modelsRoot(home);
	const staging = path.join(root, '.staging');
	if (await exists(staging)) {
		return staging;
	}
	let best: string | undefined;
	let bestSize = -1;
	for (const name of await readdir(root)) {
		if (!name.startsWith('.staging-') || name.startsWith('.staging-folder-')) {
			continue;
		}
		const dir = path.join(root, name);
		const size = await directoryBytes(dir);
		if (size > bestSize) {
			best = dir;
			bestSize = size;
		}
	}
	if (best) {
		await rename(best, staging);
		return staging;
	}
	await mkdir(staging, { recursive: true });
	return staging;
}

async function directoryBytes(dir: string): Promise<number> {
	let total = 0;
	let names: string[] = [];
	try {
		names = await readdir(dir);
	} catch {
		return 0;
	}
	for (const name of names) {
		const full = path.join(dir, name);
		try {
			const info = await stat(full);
			total += info.isDirectory() ? await directoryBytes(full) : info.size;
		} catch {
			// The file disappeared while the folder was being measured.
		}
	}
	return total;
}

async function releaseLock(file: string): Promise<void> {
	await rm(file, { force: true });
}

async function exists(file: string): Promise<boolean> {
	try {
		await stat(file);
		return true;
	} catch {
		return false;
	}
}

async function selfTest(options: InstallOptions): Promise<void> {
	if (!options.embedSelfTest || SELF_TEST.queryVector.length === 0 || SELF_TEST.documentVector.length === 0) {
		return;
	}
	const [query, document] = await options.embedSelfTest([SELF_TEST.query, SELF_TEST.document]);
	if (!query || !document || cosine(query, SELF_TEST.queryVector) < SELF_TEST.minCosine || cosine(document, SELF_TEST.documentVector) < SELF_TEST.minCosine) {
		throw new Error('self-test');
	}
}

export async function listInstalled(home = os.homedir()): Promise<string[]> {
	try {
		return await readdir(modelDir(home));
	} catch {
		return [];
	}
}
