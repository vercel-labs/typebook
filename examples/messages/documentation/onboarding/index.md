---
imports: |
  import type { Message, Author } from '../../src/index.ts'
---
# Introduce a message

A `Message` carries its text and an `Author`. Keep the author as structured data
so readers can follow their profile as well as their name.

The library's `introduce` function joins the author's name and message text.
[Open its implementation](../../src/index.ts) and inspect `message.author` to see
the profile available at that point.

```ts twoslash
const message = { text: 'Hello', author: { name: 'Ada' } }
const introduction = `${message.author.name}: ${message.text}`
```

Try a different greeting, then edit this explanation while keeping the page open.
