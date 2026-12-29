// A misspelled key in a tracked file is otherwise dropped without a word.

// Written by an older pull, or by an editor: never reported.
const ACCEPTED_KEYS = new Set(['$schema', 'revision'])

// Levenshtein distance.
function editDistance(a: string, b: string): number {
  let previous = Array.from({length: b.length + 1}, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution))
    }

    previous = current
  }

  return previous[b.length] ?? 0
}

// The known key `key` is likely a typo of, if any.
export function nearKey(key: string, known: readonly string[]): string | undefined {
  const scored = known.map((name) => ({distance: editDistance(key.toLowerCase(), name.toLowerCase()), name}))
  // A short key is two edits away from unrelated ones.
  return scored.filter(({distance}) => distance <= (key.length > 3 ? 2 : 1)).toSorted((a, b) => a.distance - b.distance)[0]?.name
}

export function unknownKeys(data: Record<string, unknown>, known: readonly string[]): string[] {
  return Object.keys(data).filter((key) => !known.includes(key) && !ACCEPTED_KEYS.has(key))
}

export function describeKeys(keys: string[], known: readonly string[]): string {
  return keys
    .map((key) => {
      const near = nearKey(key, known)
      return near ? `"${key}" (did you mean "${near}"?)` : `"${key}"`
    })
    .join(', ')
}
