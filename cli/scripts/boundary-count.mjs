// ESLint formatter for eslint.boundaries.mjs: the violations per boundary, then each one.
const BOUNDARY = /\[[a-z]+ -> [a-z]+\]/u

export default function boundaryCount(results) {
  const counts = new Map()
  const lines = []
  for (const result of results) {
    const file = result.filePath.slice(result.filePath.indexOf('/src/') + 1)
    for (const {line, message} of result.messages) {
      const boundary = BOUNDARY.exec(message)?.[0] ?? message
      counts.set(boundary, (counts.get(boundary) ?? 0) + 1)
      lines.push(`${boundary} ${file}:${line}`)
    }
  }

  const byName = (a, b) => a.localeCompare(b)
  const total = lines.length
  const summary = counts.keys().toArray().toSorted(byName).map((boundary) => `${String(counts.get(boundary)).padStart(4)} ${boundary}`)
  return [...summary, `${String(total).padStart(4)} total`, '', ...lines.toSorted(byName)].join('\n') + '\n'
}
