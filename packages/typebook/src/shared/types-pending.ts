/**
 * What a reader sees while the compiler answers for types they asked to see: in
 * an API definition, in an inspection's further level, and in a preview that
 * has not opened yet. It is shown exactly while a request is outstanding, and
 * is gone when its answer, an error, or a cancellation arrives. Each
 * stylesheet reveals it after `--types-pending-delay`, so an answer that is
 * already at hand shows nothing.
 */
export const typesPending = 'Loading types…'
