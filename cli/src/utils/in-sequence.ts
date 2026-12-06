// Runs `step` on each item one after another, in order, and returns the results in order. For
// loops that must not run concurrently: writes to a live site, one request at a time, a log
// that follows the order, a failure that must stop the rest.
export async function inSequence<T, R>(items: Iterable<T>, step: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const iterator = items[Symbol.iterator]()
  const results: R[] = []
  const next = async (): Promise<R[]> => {
    const current = iterator.next()
    if (current.done === true) return results
    results.push(await step(current.value, results.length))
    return next()
  }

  return next()
}
