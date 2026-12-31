export {
	CODE_INDEX_DB_NAME,
	CODE_INDEX_DIR,
	CODE_INDEX_DDL,
	CODE_INDEX_EMBEDDER,
	CODE_INDEX_NEURAL_EMBEDDER,
	CODE_INDEX_SCHEMA_VERSION,
} from './schema.ts';
export {
	contentHash,
	decodeVector,
	encodeVector,
	extractFile,
	extractFileAsync,
	extractSymbols,
	languageOf,
	type ExtractedChunk,
	type ExtractedFile,
	type ExtractedImport,
	type ExtractedRef,
	type ExtractParser,
	type ExtractedSymbol,
} from './extract.ts';
export {
	CodeIndexStore,
	codeIndexDbPath,
	reciprocalRankFusion,
	type CodeIndexHit,
	type CodeIndexNeuralVector,
	type CodeIndexQueryResult,
	type CodeIndexUpsertResult,
} from './store.ts';
export {
	NEURAL_EMBED_DIMS,
	NEURAL_EMBEDDER,
	configureEmbedder,
	createEmbedder,
	cosine as neuralCosine,
	type Embedder,
	type EmbedderConfig,
} from './embeddings.ts';
export {
	VECTOR_DB_NAME,
	VectorStore,
	vectorDbPath,
} from './vector-store.ts';
export {
	ensureTreeSitter,
	extractWithTreeSitter,
	grammarForFile,
	treeSitterReady,
} from './tree-sitter-ast.ts';
export {
	DEFAULT_SKIP_DIRS,
	hasSkippedDir,
	isBinaryPath,
	loadIgnoreFromFiles,
	mergeIgnoreSets,
	parseIgnoreText,
	shouldExcludePath,
	vscodeExcludeGlob,
	type IgnoreRule,
	type IgnoreSet,
} from './ignore.ts';
export {
	extractImports,
	extractIntelligence,
	extractRefs,
	isConfigPath,
	resolveImport,
} from './intelligence.ts';
export {
	emptyAliasResolver,
	inferPythonRoots,
	parseTsconfigPaths,
	resolveWithAliases,
	type AliasResolver,
	type PathAlias,
} from './resolve-aliases.ts';
export {
	formatScore,
	hitMatches,
	meanReciprocalRank,
	recallAtK,
	recordRetrievalLatency,
	summarizeLatencies,
	type JudgedQuery,
	type RankedHit,
	type RetrievalLatencySample,
} from './metrics.ts';
export { rerankHits } from './rerank.ts';
export { DEFAULT_PER_FILE_CAP, collapseHits, demoteRelated } from './collapse.ts';
export type { CollapseOptions, CollapsedHit } from './collapse.ts';
export {
	PARENT_BODY_MAX_LINES,
	STRUCTURAL_BUDGET,
	buildPathCatalog,
	classifyTest,
	composeParentBody,
	conventionCandidates,
	parseHeritage,
} from './expand.ts';
export type { Heritage, ParentBody, ParentBodyInput, PathCatalog, RelatedCandidate } from './expand.ts';
export { CHARS_PER_TOKEN, estimateTokens, hitExcerpt, packContext } from './context-pack.ts';
export type { OutlineLine, PackedSnippet, PackOptions, PackResult } from './context-pack.ts';
export { EXPLORE_DEFAULT_BUDGET, EXPLORE_MAX_FOLLOW, EXPLORE_MAX_ROUNDS, exploreCode, mergeRankedHits, referencedIdentifiers } from './explore.ts';
export type { ExploreDeps, ExploreInput, ExploreResult } from './explore.ts';
export { ANN_BRUTE_LIMIT, ANN_CANDIDATE_CAP } from './vector-store.ts';
export { AnnIndex, quantizeInt8 } from './ann.ts';
export { DEFAULT_QUERY_TASK, embedDocuments, embedQueries, formatQueryForEmbedding, resolveEmbedDims, resolveQueryInstruction, truncateMatryoshka } from './embeddings.ts';
export {
	CircuitBreaker,
	DEFAULT_REMOTE_BUDGET_MS,
	isMirrorInSync,
	mergeRemoteHits,
	parseRemoteQueryResponse,
	resolveRemoteBudgetMs,
	runWithBudget,
	type RemoteOutcome,
	type RemoteRetrievalMetrics,
} from './remote-routing.ts';
export { generatedReason, isGeneratedPath } from './generated.ts';
export { normalizeSymbolKind } from './symbol-kind.ts';
export { localArchitectureSummary, parseArchitectureSummary, pickArchitectureSummary, MAX_SUMMARY_CHARS } from './architecture-summary.ts';
export type { ArchitectureFacts, ArchitectureSummary, RemoteArchitectureSummary, ArchitectureSummarySource } from './architecture-summary.ts';
export { CodeIntel } from './intel-queries.ts';
export type { ArchitectureInfo, DefinitionHit, EndpointInfo, OutlineSymbol, ReferenceHit, TableInfo } from './intel-queries.ts';
export { hubFiles, importCycles, moduleMap, moduleOf, reachable, shortestPath } from './graph.ts';
export type { Edge, Reached } from './graph.ts';
export { extractPackages, isManifestPath, packageIdentity, workspaceGlobs } from './manifests.ts';
export { extractColumns } from './schema-extract.ts';
export { composeRoute, extractApiCalls, extractEndpoints, routeKey, routeMatches } from './endpoints.ts';
export { extractConfig, extractEnvUsage } from './config-extract.ts';
export { resolveJvmImport, workspacePackageAliases } from './resolve-aliases.ts';
export type { ExtractedColumn, ExtractedEndpoint, ExtractedPackage } from './types.ts';
export { introspectSqlite } from './sqlite-introspect.ts';
export type { SqliteTable } from './sqlite-introspect.ts';
export {
	DEFAULT_MAX_TABLES,
	dbSecretKey,
	describeConnection,
	introspectDatabase,
	introspectMysql,
	introspectPostgres,
	isLoopbackHost,
	parseDbUrl,
	resolveTls,
	scrubDbError,
} from './db-introspect.ts';
export type { DbDriver, DbEngine, DbStructure, DbTable, DbTls, IntrospectOptions, ParsedDbUrl } from './db-introspect.ts';
export {
	capOutput,
	formatArchitecture,
	formatDatabase,
	formatCallees,
	formatCallers,
	formatDefinitions,
	formatEndpoints,
	formatEnvUsage,
	formatOutline,
	formatPackages,
	formatReach,
	formatReferences,
	formatSchema,
	formatSqlite,
} from './intel-format.ts';
export { CODE_INDEX_WIRE_VERSION, toWireFile } from './wire.ts';
export {
	DOCUMENT_PREFIX,
	QUERY_PREFIX,
	SCAVENGE_DIMS,
	SCAVENGE_MODEL_ID,
	createLocalEmbedder,
	localModelReady,
} from './local-embedder.ts';
export {
	installDownloadActive,
	installFromFolder,
	installModel,
	modelInstalled,
	platformSupported,
	readInstallProgress,
	removeModel,
} from './model-install.ts';
export type { SharedInstallProgress } from './model-install.ts';
export { ByteRate, formatByteSize, formatDownloadSpeed } from './download-status.ts';
export { runEmbedQueue } from './embed-queue.ts';
export { LANE_WEIGHTS, classifyQuery, normalizeActivePaths, resolveLaneWeights } from './query-class.ts';
export type { ClassifiedQuery, LaneWeightOverrides, LaneWeights, QueryClass, RetrievalLane } from './query-class.ts';
export { toFtsMatch, toFtsPhrase, type CodeIndexQueryOptions } from './store.ts';
export {
	CONTEXT_USAGE_FILE,
	contextUsagePath,
	ContextUsageTracker,
	appendContextUsageSample,
	appendContextUsageViaHost,
	contextUsageEnabled,
	contextUsageReportEnabled,
	contextUsageReportSection,
	formatContextUsage,
	isEditToolName,
	isReadToolName,
	parseSearchOutputHits,
	summarizeContextUsageLog,
	toolInputPaths,
	type ContextUsageHit,
	type ContextUsageLogSummary,
	type ContextUsageQuerySummary,
	type ContextUsageRetrieval,
	type ContextUsageSummary,
	type ContextUsageUsage,
} from './context-usage.ts';
export { reportContextUsage } from './context-usage-report.ts';
