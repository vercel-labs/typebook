import { svg } from 'lit'

const paths = {
  expand: svg`<path d="m8 7 4-4 4 4M12 3v18m-4-4 4 4 4-4" />`,
  definition: svg`<path d="m8 8-4 4 4 4m8-8 4 4-4 4m-3-13-2 18" />`,
  close: svg`<path d="m6 6 12 12M18 6 6 18" />`,
  copy: svg`<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" />`,
}

export function inspectionIcon(name: keyof typeof paths) {
  return svg`<svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >${paths[name]}</svg>`
}
