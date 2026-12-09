---
imports: |
  import { greet } from '../../src/index.ts'
---
# Send a greeting

`greet` takes a name and returns a line you can show or send:

```ts
greet('Ada') // 'Hi Ada!'
```

Without a second argument the greeting is casual.
[Choose a tone](tone.md) when that is too familiar.
