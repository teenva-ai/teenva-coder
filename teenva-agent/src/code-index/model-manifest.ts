/**
 * Pinned first-use download for Scavenge 270M Q8 and ONNX Runtime 1.31.1.
 * Checksums decide whether a file is accepted, whichever source it came from.
 */

export const SCAVENGE_MODEL_ID = 'scavenge-270m-v2';
export const SCAVENGE_MODEL_VERSION = '269f59be';
export const SCAVENGE_DIMS = 768;
export const ONNXRUNTIME_VERSION = '1.31.1';
export const QUERY_PREFIX = 'task: code retrieval | query: ';
export const DOCUMENT_PREFIX = 'title: none | text: ';

export interface ManifestFile {
	path: string;
	bytes: number;
	sha256: string;
	/** Path on the Teenva download server, when it differs from the install name. */
	source?: string;
}

export const MODEL_FILES: readonly ManifestFile[] = [
	{ path: 'onnx/model_q8.onnx', bytes: 7_881_110, sha256: 'd4feb9b84ddc6dee22430731b87e47784613f9e9dc9ef4f7b8f6b81f4bac1b67' },
	{ path: 'onnx/model_q8.onnx.data', bytes: 237_990_912, sha256: '3dcde0c1679997b424a5391c6febde6f1ae2e8ad37d4b29b8c4700b31e49ee57' },
	{ path: 'tokenizer.json', bytes: 32_170_763, sha256: 'c9ee6b10705c380ac66ab3e8929d42933fc51969070fca4180eaa44a977b1faa' },
	{ path: 'tokenizer_config.json', bytes: 1_762, sha256: 'fbfbe2d8188f579e534ea2715e80f3be832621fbf84c8ee1ff3c754bba169cac' },
	{ path: 'config.json', bytes: 2_374, sha256: '4ed12389340a0bca95dbafe65c0c22ba95832900c1f1b921d600953fcf841d16' },
	{ path: 'LICENSE', bytes: 10_142, sha256: '09e8a9bcec8067104652c168685ab0931e7868f9c8284b66f5ae6edae5f1130b' },
	{ path: 'NOTICE', bytes: 493, sha256: '1d1739e7f384ce69e09c71511f9916c8215b5084384094f3f5f09b76cbb1d1d3' },
];

const RUNTIME_JS: readonly ManifestFile[] = [
	{ path: 'package.json', bytes: 1_593, sha256: '41aedb3e877786245ab4dc0f533cda63f7d971b5c5fec171eafca9fb9572a8d5' },
	{ path: 'dist/binding.js', bytes: 1_590, sha256: '2a85ac5de943c7222aae5ca2897f52d73891f528d4295b701fab077470c668c0' },
	{ path: 'dist/backend.js', bytes: 6_316, sha256: '67e1c8bf72817a4dd0d598aa660ba431a9b3e90c6504e002a902e13bee523cf2' },
	{ path: 'dist/index.js', bytes: 1_602, sha256: '019eb02133b94b1f7fdf2d89eb93b590ce1288d271f7b280647fb3978e6391fa' },
	{ path: 'dist/version.js', bytes: 361, sha256: 'd83ca5483dba1d108ec2cac1b6d0f3e11d865546e897683a6ec825c93193723c' },
];

/** Node needs the shared JS API next to the native runtime. */
const RUNTIME_COMMON: readonly ManifestFile[] = [
	{ path: 'node_modules/onnxruntime-common/package.json', bytes: 977, sha256: 'c8e59240260cd3d230f1417765e0dbe098323ef65a5785991059de1bd5d7cde0' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/package.json', bytes: 20, sha256: '091a04fa67c7907b98e106fcff8b964e13129754fce72d24f3025b97c4887fa3' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/backend-impl.js', bytes: 7_357, sha256: '7ec5d5b37145f23fb776d11cb8dab749caa162fade9eddab100d8edfe56c3de4' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/backend.js', bytes: 433, sha256: '325aaee7a2649ea27629666f3ca01c0d80b9751e704ce502e43a8352390749b4' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/env-impl.js', bytes: 969, sha256: '35cd8cac33973538eab471b68622c86c35a6896f4307d1a74c9ca0eda7abbac6' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/env.js', bytes: 366, sha256: '22c7647f8ca1c1b83b437a92b95fee1457fcb72866fa029616b8f146dc609be8' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/index.js', bytes: 2_008, sha256: '4c532c6b100d176594e0175757fe373d09e12abd5277695c376a40affddfaace' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/inference-session-impl.js', bytes: 9_960, sha256: '80455e8b5278e66721c1f680765fb430502771edb2854683652cec696474d971' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/inference-session.js', bytes: 467, sha256: '458be26f316c5068d32a56ddbc30ca0aa687c636e079b3d161a69f0f14a683f1' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/lora-adapter-impl.js', bytes: 1_104, sha256: '490c28348ae9681d8b73f5c15e31c093a3a27cb90af3d77e9a284b28899d4cad' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/lora-adapter.js', bytes: 432, sha256: '18c3f4b891c2a9f758fd223061f006b40b36cff39aed46c42cda50e9546d8668' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/onnx-model.js', bytes: 211, sha256: '667f5fdac4b6df25e17f8a864d4dc619507f541f9fa0aafb6d3572fcca1e25e5' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/onnx-value.js', bytes: 211, sha256: '8446854766f4955ce438a7338216f49223767ecc508bb502b73a3dc1a1f1998e' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-conversion-impl.js', bytes: 8_067, sha256: '9815e72c0bb91896035de93b3113a2256a1a998bc53c7b5e6bf5fb4e93714766' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-conversion.js', bytes: 218, sha256: '28cc462d4a9ea556ecc86c0e6d16a51d61b58d5bc5b4b7b48976b14bc8035bdc' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-factory-impl.js', bytes: 11_656, sha256: 'a3204838a2c14416e4e61c968dc17c663ab3c9b8b2c4a8b7f2a1c5b06e3e5173' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-factory.js', bytes: 215, sha256: '13b8d735350b828a49bda8aeec50b1dac888cf42268006efc4312f50a88b6906' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-impl-type-mapping.js', bytes: 2_995, sha256: '333110edbbffdb7575ea340cb341bcaf691862d6594a649db28097f7d8cb19b7' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-impl.js', bytes: 16_458, sha256: '11645352ba5d08971344717d3339f86aac560f84f29229b2ebe07f1ec8aa8905' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-utils-impl.js', bytes: 2_213, sha256: 'e7b1db989d33d54bdd1807b080a0989ff0b10d5f7dd8c93b92bbf293103aa4d5' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor-utils.js', bytes: 213, sha256: 'd3f577e90dc2257c72ac728e5e6355c34af0342d971158d9f22b69d22aa97b8d' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/tensor.js', bytes: 393, sha256: '9097114de356750f36f28776fa6ccd08d13694f0f9aac9e7669c30b6c43153f7' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/trace.js', bytes: 2_496, sha256: 'faecd0df94998d786e2085d56aa6003449f1ac3b35c350e0d2762498604e5d72' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/type-helper.js', bytes: 212, sha256: '7f786da8d2a611ad751c70a74edf4d9acfccd26be8e5c6b1cb730f982892bf32' },
	{ path: 'node_modules/onnxruntime-common/dist/cjs/version.js', bytes: 361, sha256: 'd83ca5483dba1d108ec2cac1b6d0f3e11d865546e897683a6ec825c93193723c' },
];

const RUNTIME_NATIVE: Record<string, readonly ManifestFile[]> = {
	'linux-x64': [
		{ path: 'bin/napi-v6/linux/x64/libonnxruntime.so.1', bytes: 47_552_704, sha256: 'f19a4da48c4c65e0cdccff82354482f657fa91a3455b66174195b94ca55b0e6f' },
		{ path: 'bin/napi-v6/linux/x64/onnxruntime_binding.node', bytes: 519_712, sha256: 'e3a108803b8bd33c8e9691b52921c37bede7a6886251aa41219f053d268ee231' },
	],
	'linux-arm64': [
		{ path: 'bin/napi-v6/linux/arm64/libonnxruntime.so.1', bytes: 25_266_408, sha256: '152fb7d2f4f06acc5a38627fbca3e56ba2a9b984cb060d2ac500ac272afbb9ba' },
		{ path: 'bin/napi-v6/linux/arm64/onnxruntime_binding.node', bytes: 551_752, sha256: '5d943f6bf8f65c40213bac636f19bcb227ee1d188417c4b6a6f70062579cfb84' },
	],
	'darwin-arm64': [
		{ path: 'bin/napi-v6/darwin/arm64/libonnxruntime.1.31.1.dylib', bytes: 45_331_560, sha256: '9a362365243b56da98a2ad65128a32d6f8066d1f39ce697e0fce997adf0586dc' },
		{ path: 'bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib', bytes: 45_331_560, sha256: '9a362365243b56da98a2ad65128a32d6f8066d1f39ce697e0fce997adf0586dc' },
		{ path: 'bin/napi-v6/darwin/arm64/onnxruntime_binding.node', bytes: 323_512, sha256: '95ab5698fbcb34d035ea98266156ad5a06b76d0ee739ea42d660df6901df390a' },
	],
	'win32-x64': [
		{ path: 'bin/napi-v6/win32/x64/DirectML.dll', bytes: 18_527_544, sha256: 'd16be72fa002dd610cca93e376f0ef44865dfce43de4b7bf9738af22534f7a9d' },
		{ path: 'bin/napi-v6/win32/x64/dxcompiler.dll', bytes: 17_986_400, sha256: '430eed027979399769a325b60319aca4e4afa4daebe475d3c763dcf2a0190a72' },
		{ path: 'bin/napi-v6/win32/x64/onnxruntime.dll', bytes: 31_736_672, sha256: 'beb6e1edba0e74c132453fe4df113da2ea2b99ef8ea7dfc25696a872efd11c45' },
		{ path: 'bin/napi-v6/win32/x64/onnxruntime_binding.node', bytes: 358_200, sha256: '8d9f996ff7dcc60c4899aa87aa7abe07d806f9c314882f44a001d0fd8a23d16f' },
	],
	'win32-arm64': [
		{ path: 'bin/napi-v6/win32/arm64/DirectML.dll', bytes: 18_444_600, sha256: '4bb0639eb23a02de2c5f1eddd117f13330819f55b556e8c75068b68ad1a3516e' },
		{ path: 'bin/napi-v6/win32/arm64/dxcompiler.dll', bytes: 22_285_624, sha256: '4a77bcadf4d437ad50d10517bb0b4a5a4c2fc84b1fde4d1cf5a5abe9e2dce431' },
		{ path: 'bin/napi-v6/win32/arm64/onnxruntime.dll', bytes: 32_835_936, sha256: '14d1cd398fa5bc8b5c61bdfba899f17b40550012ec2884955ce656a5d8a8ff77' },
		{ path: 'bin/napi-v6/win32/arm64/onnxruntime_binding.node', bytes: 504_160, sha256: '6f34d4635793371c85e5260dbdc0864c2ef62ccfcb1f439afa3501ba6f8d530d' },
	],
};

export const SELF_TEST = {
	query: `${QUERY_PREFIX}find the login handler`,
	document: `${DOCUMENT_PREFIX}export function login() { return true; }`,
	/** Filled after the prototype run. Empty means checksums alone decide the install. */
	queryVector: [] as number[],
	documentVector: [] as number[],
	minCosine: 0.98,
};

export function runtimeKey(platform: string = process.platform, arch: string = process.arch): string | undefined {
	const key = `${platform}-${arch}`;
	return RUNTIME_NATIVE[key] ? key : undefined;
}

export function runtimeFiles(platform: string = process.platform, arch: string = process.arch): ManifestFile[] {
	const native = RUNTIME_NATIVE[`${platform}-${arch}`];
	return native ? [...RUNTIME_JS, ...RUNTIME_COMMON, ...native] : [];
}

export function downloadBytes(platform: string = process.platform, arch: string = process.arch): number {
	return [...MODEL_FILES, ...runtimeFiles(platform, arch)].reduce((sum, file) => sum + file.bytes, 0);
}

export function teenvaModelUrl(base: string, kind: 'model' | 'runtime', file: ManifestFile, platformKey?: string): string {
	const root = base.replace(/\/$/, '');
	if (kind === 'model') {
		return `${root}/api/v1/downloads/teenva-models/files/${SCAVENGE_MODEL_VERSION}/${file.path}`;
	}
	if (file.path.startsWith('node_modules/onnxruntime-common/')) {
		const inner = file.path.slice('node_modules/onnxruntime-common/'.length);
		return `${root}/api/v1/downloads/teenva-models/files/onnxruntime/${ONNXRUNTIME_VERSION}/common/${inner}`;
	}
	return `${root}/api/v1/downloads/teenva-models/files/onnxruntime/${ONNXRUNTIME_VERSION}/${platformKey ?? ''}/${file.path}`;
}

export function isCommonRuntimeFile(file: ManifestFile): boolean {
	return file.path.startsWith('node_modules/onnxruntime-common/');
}
