/** A bounded sequence comparison. Values stay intact; rendering never interprets diff markup. */
export interface SequenceChange<T> {
  readonly kind: 'same' | 'added' | 'removed'
  readonly value: T
}

export function sequenceChanges<T>(
  before: readonly T[],
  after: readonly T[],
  key: (value: T) => string,
): readonly SequenceChange<T>[] {
  const left = before.map(key)
  const right = after.map(key)
  // Large documents remain readable without an unbounded quadratic allocation.
  if ((left.length + 1) * (right.length + 1) > 1_000_000) {
    return [
      ...before.map((value) => ({ kind: 'removed' as const, value })),
      ...after.map((value) => ({ kind: 'added' as const, value })),
    ]
  }
  const width = right.length + 1
  const lengths = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        left[i] === right[j]
          ? 1 + lengths[(i + 1) * width + j + 1]!
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
    }
  }
  const changes: SequenceChange<T>[] = []
  let i = 0
  let j = 0
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      changes.push({ kind: 'same', value: after[j++]! })
      i++
    } else if (
      i < left.length &&
      (j === right.length ||
        lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!)
    ) {
      changes.push({ kind: 'removed', value: before[i++]! })
    } else {
      changes.push({ kind: 'added', value: after[j++]! })
    }
  }
  return changes
}

/** Keep inline Markdown constructs whole, so a diff cannot break their formatting. */
export function proseWords(text: string): readonly string[] {
  return (
    text.match(
      /`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\)|\s+|[^\s]+/g,
    ) ?? []
  )
}

/** Pair consecutive replacements in document order so neighboring edited blocks stay together. */
export function pairReplacements<T>(
  changes: readonly SequenceChange<T>[],
): readonly SequenceChange<T>[] {
  const paired: SequenceChange<T>[] = []
  for (let index = 0; index < changes.length;) {
    if (changes[index]!.kind === 'same') {
      paired.push(changes[index++]!)
      continue
    }
    const removed: SequenceChange<T>[] = []
    const added: SequenceChange<T>[] = []
    while (index < changes.length && changes[index]!.kind !== 'same') {
      const change = changes[index++]!
      if (change.kind === 'removed') removed.push(change)
      else added.push(change)
    }
    for (let row = 0; row < Math.max(removed.length, added.length); row++) {
      if (removed[row]) paired.push(removed[row]!)
      if (added[row]) paired.push(added[row]!)
    }
  }
  return paired
}
