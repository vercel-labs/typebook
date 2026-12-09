export type ExpansionAction = 'first' | 'last' | '1' | '-1'

const commands = {
  first: '--reset-type',
  '-1': '--collapse-type',
  '1': '--expand-type',
  last: '--fully-expand-type',
} as const

/** Visibility and availability are shared by every presentation of these views. */
export interface ExpansionAvailability {
  readonly expandable: boolean
  readonly multiple: boolean
  readonly next: boolean
}

export function expansionControls(
  level: number,
  count: number | ExpansionAvailability,
) {
  let availability: ExpansionAvailability
  if (typeof count === 'number') {
    availability = {
      expandable: count > 1,
      multiple: count > 2,
      next: level < count - 1,
    }
  } else availability = count
  return (
    [
      {
        action: 'first',
        hidden: !availability.multiple || level === 0,
        disabled: level === 0,
      },
      { action: '-1', hidden: !availability.expandable, disabled: level === 0 },
      {
        action: '1',
        hidden: !availability.expandable,
        disabled: !availability.next,
      },
      {
        action: 'last',
        hidden: !availability.multiple,
        disabled: !availability.next,
      },
    ] as const
  ).map((control) => ({
    ...control,
    command: commands[control.action],
  }))
}

/** Both API definitions and inline inspectors traverse the same ordered views. */
export function expansionLevel(
  current: number,
  action: ExpansionAction,
  count: number,
): number {
  if (action === 'first') return 0
  if (action === 'last') return Math.max(0, count - 1)
  return Math.max(0, Math.min(count - 1, current + Number(action)))
}

export function expansionAction(
  command: string,
  level: number,
  count: number | ExpansionAvailability,
): ExpansionAction | undefined {
  const control = expansionControls(level, count).find(
    (control) => control.command === command,
  )
  if (!control || control.disabled || control.hidden) return
  return control.action
}
