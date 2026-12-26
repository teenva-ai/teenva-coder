export function toParagraphs(words, gapMs = 1500) {
  const paragraphs = [];
  let end = -Infinity;
  for (const word of words) {
    if (word.start - end > gapMs) paragraphs.push([]);
    paragraphs.at(-1).push(word.text);
    end = word.end;
  }
  return paragraphs.map(part => part.join(' '));
}
