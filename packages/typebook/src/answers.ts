/**
 * Answer caching in the documentation reader.
 *
 * @packageDocumentation
 * @title Answer caching
 * @category Implementation API
 */
import { fingerprintValue, type Fingerprint, type Freshness } from './fingerprint.ts'

/**
 * Something an answer consumed: a source input, or another cache's answer. Its
 * current fingerprint is observed when the consumer is asked again.
 */
export interface Dependency {
  /** A compiler state is consumed by its freshness: it can be read again without its content changing. */
  readonly fingerprint: Fingerprint | Freshness
  readonly current: () => Fingerprint | Freshness | Promise<Fingerprint | Freshness>
  /** An observed input value needed to describe the dependency outside this process. */
  readonly value?: unknown
  /** What the current answer consumed. Equal values can have different inputs. */
  readonly dependencies?: (() => DependencyState | Promise<DependencyState>) | undefined
}

/** A current value and the dependencies that produced it. */
export interface DependencyState {
  readonly fingerprint: Fingerprint | Freshness
  readonly dependencies: ReadonlyMap<string, Dependency>
}

export interface Answer<V> {
  readonly value: V
  /** The identity of the value; consumers reuse their own answers while it is unchanged. */
  readonly fingerprint: Fingerprint
  readonly dependencies: ReadonlyMap<string, Dependency>
}

/**
 * An answer computed for one request and not remembered: nothing reuses it, so
 * it has no dependencies to check. Its fingerprint is its value's, as a
 * remembered answer's is, so the same value has the same identity either way.
 */
export function unremembered<V>(value: V): Answer<V> {
  return { value, fingerprint: fingerprintValue(value), dependencies: new Map() }
}

/** Collects what an ordinary function consumed while computing an answer. */
export class Reads {
  readonly #dependencies = new Map<string, Dependency>()

  /** A source input, identified by key, with a way to observe its fingerprint. */
  add(key: string, current: () => Fingerprint): void {
    if (!this.#dependencies.has(key)) this.#dependencies.set(key, { fingerprint: current(), current })
  }

  /** A value already observed with its fingerprint: another answer, or the compiler's state. */
  record(key: string, fingerprint: Fingerprint | Freshness, current: Dependency['current'], description: Pick<Dependency, 'dependencies' | 'value'> = {}): void {
    if (!this.#dependencies.has(key)) this.#dependencies.set(key, { ...description, fingerprint, current })
  }

  get dependencies(): ReadonlyMap<string, Dependency> {
    return this.#dependencies
  }

  /**
   * The inputs beneath these answers, including answers reused without running
   * their functions. Follow each answer's current dependencies: an equal result
   * can have been recomputed from different inputs while its consumer is reused.
   * A different value invalidates the consumer's output. The caller must also
   * validate the source revision before publishing: inputs can change while
   * this graph is traversed.
   */
  async inputs(): Promise<{ readonly inputs: ReadonlyMap<string, Dependency>; readonly changed: readonly string[] }> {
    const inputs = new Map<string, Dependency>()
    const changed = new Set<string>()
    const answers = new Map<string, DependencyState>()
    const visit = async (dependencies: ReadonlyMap<string, Dependency>) => {
      for (const [key, dependency] of dependencies) {
        if (dependency.dependencies) {
          const remembered = answers.get(key)
          const current = remembered ?? await dependency.dependencies()
          // Resolve and traverse an answer once, but check every consumer:
          // two outputs may have consumed different values of the same answer.
          if (current.fingerprint !== dependency.fingerprint) changed.add(key)
          if (!remembered) {
            answers.set(key, current)
            if (current.fingerprint === dependency.fingerprint) await visit(current.dependencies)
          }
        } else {
          const previous = inputs.get(key)
          if (previous && previous.fingerprint !== dependency.fingerprint) changed.add(key)
          inputs.set(key, dependency)
        }
      }
    }
    await visit(this.#dependencies)
    return { inputs, changed: [...changed] }
  }
}

/**
 * Thrown by a computation whose inputs were still being written when it read
 * them, and may be for some time: an install under way. Computing again at
 * once would meet the same, so a cache reports it rather than trying again,
 * whether it computed the answer or was checking one it remembered, and
 * remembers nothing of it. Whoever asked can ask again later.
 */
export class InputsUnsettledError extends Error {}

export interface CacheWork {
  /** The function ran. */
  computed: number
  /** It ran and produced the value it had before, so consumers can keep theirs. */
  unchanged: number
  /** Every dependency still matched; nothing ran. */
  reused: number
}

/**
 * An explicit cache over one ordinary function. Each answer remembers what it
 * consumed. Reuse compares those fingerprints; it never recomputes the answer
 * itself to find out whether it changed. When a consumed answer had to be
 * recomputed but kept its value, the consumer is still reused.
 */
export class AnswerCache<V> {
  readonly name: string
  readonly work: CacheWork = { computed: 0, unchanged: 0, reused: 0 }
  readonly #compute: (key: string, reads: Reads) => V | Promise<V>
  readonly #revision: () => number
  readonly #entries = new Map<string, Answer<V>>()
  readonly #pending = new Map<string, Promise<Answer<V>>>()

  /**
   * `revision` names the source state; an answer computed while it changed is
   * computed again, so no answer mixes two states.
   */
  constructor(name: string, revision: () => number, compute: (key: string, reads: Reads) => V | Promise<V>) {
    this.name = name
    this.#revision = revision
    this.#compute = compute
  }

  /** The current answer for a key, optionally consumed by `reads`. Concurrent requests share one evaluation. */
  get(key: string, reads?: Reads): Promise<Answer<V>> {
    let pending = this.#pending.get(key)
    if (!pending) {
      pending = this.#evaluate(key).finally(() => this.#pending.delete(key))
      this.#pending.set(key, pending)
    }
    if (!reads) return pending
    return pending.then((answer) => {
      reads.record(`${this.name}:${key}`, answer.fingerprint, async () => (await this.get(key)).fingerprint, { dependencies: () => this.get(key) })
      return answer
    })
  }

  /** The value, recorded in `reads` as a dependency on this answer. */
  async read(key: string, reads: Reads): Promise<V> {
    return (await this.get(key, reads)).value
  }

  async #evaluate(key: string): Promise<Answer<V>> {
    for (;;) {
      const revision = this.#revision()
      const remembered = this.#entries.get(key)
      if (remembered && (await unchanged(remembered))) {
        if (this.#revision() !== revision) continue
        this.work.reused++
        return remembered
      }
      const reads = new Reads()
      let value: V
      try {
        value = await this.#compute(key, reads)
      } catch (error) {
        // A failure observed while the sources changed may only reflect that change. One that says
        // its inputs are still being written would only be met again, so it is reported.
        if (this.#revision() !== revision && !(error instanceof InputsUnsettledError)) continue
        throw error
      }
      if (this.#revision() !== revision) continue
      this.work.computed++
      const answer: Answer<V> = { value, fingerprint: fingerprintValue(value), dependencies: reads.dependencies }
      if (remembered?.fingerprint === answer.fingerprint) this.work.unchanged++
      this.#entries.set(key, answer)
      return answer
    }
  }
}

/**
 * Dependencies are checked in the order they were read; the first difference
 * ends the check. One that can no longer be observed is a difference. One
 * whose inputs are still being written is neither: computing the answer would
 * only meet it again, so it is reported as it was thrown, and the answer is
 * kept to be checked when it is next asked for.
 */
async function unchanged(answer: Answer<unknown>): Promise<boolean> {
  for (const dependency of answer.dependencies.values()) {
    let current: Fingerprint | Freshness
    try {
      current = await dependency.current()
    } catch (error) {
      if (error instanceof InputsUnsettledError) throw error
      return false
    }
    if (current !== dependency.fingerprint) return false
  }
  return true
}
