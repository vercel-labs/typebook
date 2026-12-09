import type { OrientationMap } from '../shared/orientation-map/component.ts'
import '../shared/orientation-map/component.ts'
import type { OrientationMapModel, OrientationRole } from '../shared/orientation-map/view.ts'

/**
 * Gives each orientation marker on the page its map, read from the map the page
 * publishes (render/shell.ts `renderOrientationMap`), as the original's
 * site/orientation-map-browser.ts did. A live update brings new markers and maps
 * together; they are joined again.
 */
export function startOrientationMaps(): void {
  connect()
  document.addEventListener('reader-updated', connect)
}

function connect(): void {
  const maps = new Map<string, OrientationMapModel>()
  for (const template of document.querySelectorAll<HTMLTemplateElement>('template[data-orientation-pattern]')) {
    const roles = [...template.content.querySelectorAll<HTMLElement>('section[data-role]')].flatMap((section): OrientationRole[] => {
      const link = section.querySelector('a')
      const content = section.querySelector('[data-summary]')
      if (!link || !content) return []
      const summary = document.createElement('template')
      summary.content.append(...[...content.childNodes].map((node) => node.cloneNode(true)))
      return [{
        id: section.dataset.role ?? '',
        label: section.dataset.label ?? '',
        question: section.dataset.question ?? '',
        symbol: link.textContent?.trim() ?? '',
        href: link.getAttribute('href') ?? '',
        summary,
      }]
    })
    maps.set(template.dataset.orientationPattern ?? '', { title: template.dataset.title ?? '', roles })
  }
  for (const element of document.querySelectorAll<OrientationMap>('harness-orientation-map[data-pattern]')) {
    const map = maps.get(element.dataset.pattern ?? '')
    if (map) element.map = map
  }
}
