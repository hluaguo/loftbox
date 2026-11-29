export function mutationQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return function enqueue<T>(change: () => Promise<T>): Promise<T> {
    const result = tail.then(change)
    tail = result.catch(() => undefined)
    return result
  }
}
