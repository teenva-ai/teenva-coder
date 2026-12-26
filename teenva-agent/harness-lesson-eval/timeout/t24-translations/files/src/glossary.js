export function applyGlossary(text, terms) {
  return Object.entries(terms).reduce((result, [term, wanted]) => result.replaceAll(term, wanted), text);
}
