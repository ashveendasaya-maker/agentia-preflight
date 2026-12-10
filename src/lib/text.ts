/**
 * Whole-word search done with plain string matching. The names come from file paths, which may contain regex
 * syntax, so no pattern is ever built from them.
 */
export function mentionsWord(source: string, word: string): boolean {
  if (!word) return false
  const isWordChar = (ch: string | undefined) => ch !== undefined && /\w/.test(ch)
  for (let at = source.indexOf(word); at !== -1; at = source.indexOf(word, at + 1)) {
    if (!isWordChar(source[at - 1]) && !isWordChar(source[at + word.length])) return true
  }
  return false
}
