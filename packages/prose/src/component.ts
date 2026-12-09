import { LitElement, css, html, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import {
  evidenceReaders,
  evidenceStyles,
} from '@typebook/json'
import '@typebook/json'
import {
  proseBlocks,
  type ProseBlock,
  type ProseSourceBlock,
} from './reading.ts'
import { sequenceChanges, proseWords, pairReplacements } from './changes.ts'

function inlineText(text: string): unknown {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g)
    .map((part) => {
      if (/^`[^`\n]+`$/.test(part))
        return html`<code>${part.slice(1, -1)}</code>`
      if (/^\*\*[^*\n]+\*\*$/.test(part))
        return html`<strong>${part.slice(2, -2)}</strong>`
      const link = /^\[([^\]\n]+)\]\(([^\s)]+)\)$/.exec(part)
      if (link && /^(https?:\/\/|#)/i.test(link[2]!))
        return html`<a href=${link[2]!} rel="noreferrer">${link[1]}</a>`
      return part
    })
}

function defaultSourceBlock(block: ProseSourceBlock) {
  return html`<div class="source-block">
    <div class="source-label">${block.label}</div>
    <pre><code>${block.text}</code></pre>
  </div>`
}

function readingBlock(
  block: ProseBlock,
  renderSource?: (block: ProseSourceBlock) => unknown,
  renderText: (text: string) => unknown = inlineText,
) {
  switch (block.kind) {
    case 'literal':
      return html`<div class="prose">${block.text}</div>`
    case 'paragraph':
      return html`<p class="prose">${renderText(block.text)}</p>`
    case 'heading': {
      const content = renderText(block.text)
      if (block.level === 4) return html`<h4>${content}</h4>`
      if (block.level === 5) return html`<h5>${content}</h5>`
      return html`<h6>${content}</h6>`
    }
    case 'list': {
      const items = block.items.map(
        (item) =>
          html`<li value=${item.value ?? nothing}>
            <span class="item">${renderText(item.text)}</span>
          </li>`,
      )
      if (block.ordered)
        return html`<ol>
          ${items}
        </ol>`
      return html`<ul>
        ${items}
      </ul>`
    }
    case 'json':
      return html`<typebook-json
        .label=${'JSON in text'}
        .value=${block.text}
      ></typebook-json>`
    case 'source':
      return renderSource ? renderSource(block) : defaultSourceBlock(block)
  }
}

function changedWords(before: string, after: string) {
  return sequenceChanges(
    proseWords(before),
    proseWords(after),
    (word) => word,
  ).map(({ kind, value }) => {
    if (kind === 'added') return html`<ins>${inlineText(value)}</ins>`
    if (kind === 'removed') return html`<del>${inlineText(value)}</del>`
    return inlineText(value)
  })
}

function compatible(before: ProseBlock, after: ProseBlock): boolean {
  return (
    before.kind === after.kind &&
    (before.kind === 'paragraph' ||
      (before.kind === 'heading' &&
        after.kind === 'heading' &&
        before.level === after.level))
  )
}

function changedBlocks(
  before: string,
  after: string,
  renderSource?: (block: ProseSourceBlock) => unknown,
) {
  const changes = pairReplacements(
    sequenceChanges(proseBlocks(before), proseBlocks(after), (block) =>
      JSON.stringify(block),
    ),
  )
  const rendered: unknown[] = []
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index]!
    const next = changes[index + 1]
    if (
      change.kind === 'removed' &&
      next?.kind === 'added' &&
      compatible(change.value, next.value) &&
      'text' in change.value &&
      'text' in next.value
    ) {
      const previous = change.value.text
      rendered.push(
        html`<div class="revision edited">
          <span class="change-label">Edited</span
          >${readingBlock(next.value, renderSource, (text) =>
            changedWords(previous, text),
          )}
        </div>`,
      )
      index++
    } else if (
      change.kind === 'removed' &&
      next?.kind === 'added' &&
      change.value.kind === 'list' &&
      next.value.kind === 'list' &&
      change.value.ordered === next.value.ordered
    ) {
      const rows = pairReplacements(
        sequenceChanges(change.value.items, next.value.items, (item) =>
          JSON.stringify(item),
        ),
      )
      const items: unknown[] = []
      for (let row = 0; row < rows.length; row++) {
        const current = rows[row]!
        const following = rows[row + 1]
        if (
          current.kind === 'removed' &&
          following?.kind === 'added' &&
          current.value.value === following.value.value
        ) {
          items.push(
            html`<li value=${following.value.value ?? nothing}>
              <span class="item"
                >${changedWords(current.value.text, following.value.text)}</span
              >
            </li>`,
          )
          row++
        } else {
          items.push(
            html`<li
              value=${current.value.value ?? nothing}
              class=${current.kind}
            >
              <span class="item"
                >${current.kind === 'added' ? html`<ins>${inlineText(current.value.text)}</ins>` : current.kind === 'removed' ? html`<del>${inlineText(current.value.text)}</del>` : inlineText(current.value.text)}</span
              >
            </li>`,
          )
        }
      }
      rendered.push(
        html`<div class="revision edited">
          <span class="change-label">Edited list</span>${
            next.value.ordered
              ? html`<ol>
                  ${items}
                </ol>`
              : html`<ul>
                  ${items}
                </ul>`
          }
        </div>`,
      )
      index++
    } else if (change.kind === 'same') {
      rendered.push(readingBlock(change.value, renderSource))
    } else {
      rendered.push(
        html`<div class=${`revision ${change.kind}`}>
          <span class="change-label"
            >${change.kind === 'added' ? '+ Added' : '− Removed'}</span
          >${readingBlock(change.value, renderSource)}
        </div>`,
      )
    }
  }
  if (before !== after && changes.every((change) => change.kind === 'same')) {
    rendered.unshift(
      html`<p class="change-label">
        Only source formatting changed. Use original text to inspect it.
      </p>`,
    )
  }
  return rendered
}

/** Bounded prose and diff presentation; source and JSON blocks remain inspectable. */
@customElement('typebook-prose')
export class TypebookProseElement extends LitElement {
  static override readonly styles = [
    evidenceStyles,
    css`
      .revision {
        /* Keep prose on its normal reading edge; revisions occupy the gutter. */
        margin-inline-start: -12px;
        padding-block: 8px;
        padding-inline: 10px 0;
        border-inline-start: 2px solid var(--evidence-border);
        border-radius: 0 4px 4px 0;
        display: grid;
        gap: 4px;
      }
      .change-label {
        font: var(--evidence-type-caption);
        color: var(--evidence-muted);
      }
      .added {
        background: color-mix(
          in srgb,
          var(--evidence-positive) 9%,
          transparent
        );
        border-color: var(--evidence-positive);
      }
      .removed {
        background: color-mix(
          in srgb,
          var(--evidence-negative) 7%,
          transparent
        );
        border-color: var(--evidence-negative);
      }
      .removed :is(.prose, .item) {
        text-decoration: line-through;
      }
      ins {
        background: color-mix(
          in srgb,
          var(--evidence-positive) 17%,
          transparent
        );
        text-decoration: underline;
        text-decoration-color: var(--evidence-positive);
      }
      del {
        background: color-mix(
          in srgb,
          var(--evidence-negative) 12%,
          transparent
        );
        text-decoration-color: var(--evidence-negative);
      }
      .reading {
        display: grid;
        gap: 12px;
        min-width: 0;
      }
      /* Authored spacing is kept on the text. A list item collapses the
         whitespace of its own template, so formatting cannot add lines. */
      .prose,
      .item {
        white-space: pre-wrap;
      }
      .prose,
      li {
        overflow-wrap: anywhere;
        line-height: 1.6;
      }
      h4,
      h5,
      h6 {
        margin: 0;
        font: inherit;
        font-weight: 600;
      }
      ul,
      ol {
        margin: 0;
        padding-inline-start: 22px;
      }
      li + li {
        margin-top: 4px;
      }
      code {
        font-family: var(--evidence-mono);
        font-size: 0.94em;
      }
      .source-block {
        border: 1px solid var(--evidence-border);
        border-radius: 6px;
        overflow: hidden;
        min-width: 0;
      }
      .source-label {
        padding: 6px 12px;
        border-bottom: 1px solid var(--evidence-border);
        background: var(--evidence-surface);
        font: var(--evidence-type-caption);
        color: var(--evidence-muted);
      }
      .source-block pre {
        padding: 12px;
        overflow-x: auto;
        font: var(--evidence-type-data);
        color: var(--evidence-fg);
      }
    `,
  ]

  @property({ attribute: false }) accessor text = ''
  /** Null reads normally; a string compares these two exact texts. */
  @property({ attribute: false }) accessor previous: string | null = null
  /** Optional host hook to render embedded fenced code blocks. */
  @property({ attribute: false }) accessor renderSource:
    | ((block: ProseSourceBlock) => unknown)
    | undefined = undefined

  get hasExpandedDetails(): boolean {
    return evidenceReaders(this.renderRoot).some(
      (reader) => reader.hasExpandedDetails,
    )
  }

  collapseDetails(): void {
    for (const reader of evidenceReaders(this.renderRoot))
      reader.collapseDetails()
  }

  override render() {
    return html`<div class="reading">
      ${this.previous === null ? proseBlocks(this.text).map((block) => readingBlock(block, this.renderSource)) : changedBlocks(this.previous, this.text, this.renderSource)}
    </div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'typebook-prose': TypebookProseElement
  }
}
