---
imports: |
  import { greet, type Tone } from '../../src/index.ts'
---
# Choose a tone

`greet` accepts a `Tone` as its second argument. A formal greeting is a
sentence, with a full stop where the casual one has an exclamation mark:

```ts
greet('Ada', 'formal') // 'Good day, Ada.'
```

If you want a tone that isn't here yet, the
[contributor journey](contribute/index.md) starts from a fresh clone.
