/** Rows the extractors produce beyond symbols, chunks, imports and refs. */

export interface ExtractedPackage {
	name: string;
	version: string;
	/** runtime, dev, peer or optional. */
	kind: string;
	/** npm, pypi, go, cargo, maven or other. */
	ecosystem: string;
}

export interface ExtractedEndpoint {
	/** An HTTP verb, ROUTE when the framework does not say, or MOUNT for a router mounted under a prefix. */
	method: string;
	route: string;
	/** The handler function or method name. For MOUNT this is the workspace path of the mounted router file. */
	handler: string;
	handlerLine: number;
	requestModel: string;
	responseModel: string;
	startLine: number;
}

export interface ExtractedColumn {
	table: string;
	column: string;
	type: string;
	nullable: boolean;
	primaryKey: boolean;
	refTable: string;
	refColumn: string;
	startLine: number;
}
