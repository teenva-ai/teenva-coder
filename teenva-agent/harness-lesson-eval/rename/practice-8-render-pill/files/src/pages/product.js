import { readFileSync } from 'node:fs';
import * as components from '../components/index.js';

const layout = JSON.parse(readFileSync(new URL('../../layouts/product.json', import.meta.url), 'utf8'));

export function productPage(product) {
	return layout.map(({ render, field }) => components[render]?.(product[field]) ?? '').join('\n').trim();
}
