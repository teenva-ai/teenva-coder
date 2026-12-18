/** Tree-sitter node types and the regex extractors' keywords, reduced to the kinds the server and the tools understand. */

const BY_NODE_TYPE: Record<string, string> = {
	function_declaration: 'function',
	generator_function_declaration: 'function',
	function_definition: 'function',
	function_item: 'function',
	lexical_declaration: 'function',
	constructor_declaration: 'method',
	method_definition: 'method',
	method_declaration: 'method',
	method: 'method',
	class_declaration: 'class',
	abstract_class_declaration: 'class',
	class_definition: 'class',
	class_specifier: 'class',
	class: 'class',
	interface_declaration: 'interface',
	type_alias_declaration: 'type',
	type_declaration: 'type',
	enum_declaration: 'enum',
	enum_item: 'enum',
	struct_item: 'struct',
	struct_specifier: 'struct',
	struct_declaration: 'struct',
	trait_item: 'trait',
	impl_item: 'impl',
	mod_item: 'module',
	internal_module: 'module',
	module: 'module',
};

const BY_KEYWORD: Record<string, string> = {
	'function': 'function', 'function*': 'function', 'async function': 'function', 'async function*': 'function', def: 'function', fn: 'function', func: 'function', fun: 'function',
	'pub fn': 'function', const: 'const', let: 'const', var: 'const',
	'class': 'class', 'data class': 'class', 'sealed class': 'class', 'enum class': 'enum', 'sealed interface': 'interface', 'pub struct': 'struct', 'pub enum': 'enum', 'pub trait': 'trait', 'pub mod': 'module',
	interface: 'interface', type: 'type', typealias: 'type', enum: 'enum', struct: 'struct', trait: 'trait', impl: 'impl', protocol: 'interface', extension: 'impl', actor: 'class', object: 'class',
};

/** Config extractor kinds the server has no word for. They are all names of configuration, so they map to config-key. */
const CONFIG_KINDS = new Set(['service', 'ci-workflow', 'ci-job', 'script', 'k8s-resource', 'config-key']);

/** The kind to send to the server. Kinds the extractors already name well (table, endpoint, env-key, ...) pass through. */
export function normalizeSymbolKind(kind: string): string {
	const trimmed = kind.trim().toLowerCase();
	if (CONFIG_KINDS.has(trimmed)) {
		return 'config-key';
	}
	return BY_NODE_TYPE[trimmed] ?? BY_KEYWORD[trimmed] ?? (trimmed || 'symbol');
}
