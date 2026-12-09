/**
 * Parcels and the couriers who deliver them.
 *
 * @packageDocumentation
 * @title Parcels
 * @category Library
 */

/** A part of the country a courier covers. */
export interface Region {
  readonly code: string
  readonly name: string
}

/** Where a city is. */
export interface City {
  readonly name: string
  readonly region: Region
}

/** Where a parcel goes. */
export interface Address {
  readonly street: string
  readonly city: City
}

/** Something to deliver. */
export interface Parcel {
  readonly id: string
  readonly destination: Address
}

/** What a courier hands back once a parcel is delivered. */
export type Receipt = Readonly<{ parcel: Parcel; signedBy: string }>

// #region deliver
/** Deliver a parcel and return its receipt. */
export function deliver(parcel: Parcel, signedBy: string): Receipt {
  const destination = parcel.destination
  console.log(`Delivered to ${destination.street}`)
  return { parcel, signedBy }
}
// #endregion deliver

/** Describe the way from a depot to a parcel's destination, for a courier's manifest. */
export function describeRoute(depotRegion: Region, destinationAddress: Address, preferredCourierName: string, estimatedMinutesOnTheRoad: number): string {
  return `${preferredCourierName}: ${depotRegion.name} to ${destinationAddress.city.name} in ${estimatedMinutesOnTheRoad} minutes`
}

/** What every courier can do. */
export interface Courier {
  /** Say where the courier is. */
  report(): string
}

/** A courier on foot. */
export class Walker implements Courier {
  report(): string {
    return 'on foot'
  }
}

/** A courier on a bicycle. */
export class Rider extends Walker implements Courier {
  override report(): string {
    return 'on wheels'
  }
}

/**
 * How many days a parcel waits at a depot before it goes back to its sender. A courier checks
 * this before each round and leaves behind any parcel that has waited longer.
 */
export const patience = 14

/** What a depot is opened with. */
export interface DepotOptions {
  /** The name couriers know the depot by. */
  readonly name: string
  /** How many parcels it holds at once. */
  readonly capacity?: number
}

/** A place parcels wait between rounds. */
export class Depot {
  /**
   * Open a depot by name.
   * @param name - The name couriers know the depot by.
   * @param capacity - How many parcels it holds at once. Defaults to 100.
   * @example
   * ```ts
   * const depot = new Depot('North', 250)
   * ```
   */
  constructor(name: string, capacity?: number)
  /**
   * Open a depot from its settings.
   * @param options - Everything the depot is opened with.
   */
  constructor(options: DepotOptions)
  constructor(input: string | DepotOptions, capacity = 100) {
    this.name = typeof input === 'string' ? input : input.name
    this.capacity = typeof input === 'string' ? capacity : (input.capacity ?? capacity)
  }
  /** The name couriers know the depot by. */
  readonly name: string
  /** How many parcels it holds at once. */
  readonly capacity: number
}

/** A depot that also groups its parcels by region. */
export class SortingDepot extends Depot {}

/** A shelf of one kind of thing. */
export class Shelf<Item> {
  /**
   * Put the first thing on a shelf.
   * @param first - What the shelf holds first.
   */
  constructor(readonly first: Item) {}
}

/** A shelf of parcels. */
export class ParcelShelf extends Shelf<Parcel> {}

/** One trip a courier makes from a depot; each kind of trip extends this. */
export abstract class Round {
  /** @param startsAt - The name of the depot the trip leaves from. */
  protected constructor(readonly startsAt: string) {}
}

/** Proof of postage, which only the registry issues. */
export class Stamp {
  private constructor(readonly serial: number) {}
  /** The next stamp in the registry. */
  static issue(): Stamp {
    return new Stamp(1)
  }
}

/**
 * Trace one parcel by its id.
 * @param id - The id printed on the parcel.
 * @returns The receipt its courier handed back.
 * @example
 * ```ts
 * trace('p-1')
 * ```
 */
export function trace(id: string): Receipt
/**
 * Trace several parcels at once.
 * @param ids - The ids to look for, as they were asked.
 * @returns One receipt for each id.
 * @example
 * ```ts
 * trace(['p-1', 'p-2'])
 * ```
 */
export function trace(ids: readonly string[]): readonly Receipt[]
/** Both calls read the same ledger. */
export function trace(ids: string | readonly string[]): Receipt | readonly Receipt[] {
  const receipt = (id: string): Receipt => ({ parcel: { id, destination: { street: '', city: { name: '', region: { code: '', name: '' } } } }, signedBy: '' })
  return typeof ids === 'string' ? receipt(ids) : ids.map(receipt)
}

/** Keeps records of one kind under text keys. */
export class Ledger<Entry> {
  /**
   * Look up one record.
   * @param key - The key the record was filed under.
   * @returns The record.
   * @example
   * ```ts
   * ledger.find('p-1')
   * ```
   */
  find(key: string): Entry
  /**
   * Look up several records.
   * @param keys - The keys to look under.
   * @returns One record for each key.
   */
  find(keys: readonly string[]): readonly Entry[]
  /** Every lookup reads the ledger once. */
  find(keys: string | readonly string[]): Entry | readonly Entry[] {
    return typeof keys === 'string' ? this.records[0]! : this.records
  }
  /**
   * File a record.
   * @param entry - The record to keep.
   * @returns The ledger, to file another.
   */
  file(entry: Entry): this {
    this.records.push(entry)
    return this
  }
  private readonly records: Entry[] = []
}

/** A ledger of receipts; it writes no method of its own. */
export class ReceiptLedger extends Ledger<Receipt> {}

/**
 * Locate where one parcel is going.
 * @param id - The id printed on the parcel.
 * @returns The address on its label.
 * @example
 * ```ts
 * locate('p-1')
 * ```
 */
export function locate(id: string): Address
/**
 * Locate where several parcels are going.
 * @param ids - The ids to look for, as they were asked.
 * @returns One address for each id.
 */
export function locate(ids: readonly string[]): readonly Address[]
/** Both calls read the labels, never the ledger. */
export function locate(ids: string | readonly string[]): Address | readonly Address[] {
  const address = (id: string): Address => ({ street: id, city: { name: '', region: { code: '', name: '' } } })
  return typeof ids === 'string' ? address(ids) : ids.map(address)
}

/** A ledger of parcels that replaces both methods without a comment on either. */
export class AuditedLedger extends Ledger<Parcel> {
  override file(entry: Parcel): this {
    return super.file(entry)
  }
  override find(key: string | readonly string[]): never {
    throw new Error(String(key))
  }
}

/** Where vans wait between rounds. */
export class Yard {
  /** How many yards are open. */
  static open = 0

  /** Open a yard. */
  static start(): Yard {
    Yard.open++
    return new Yard()
  }

  /** Say how many yards are open. */
  static report(): string {
    return `${Yard.open} open`
  }

  /** Say what this yard holds. */
  report(): string {
    return 'empty'
  }
}

/** A yard that passes vans on to other yards. */
export class Hub extends Yard {
  static override start(): Hub {
    Yard.open++
    return new Hub()
  }

  static override report(): string {
    return `${Yard.open} open, one of them a hub`
  }

  override report(): string {
    return 'sorting'
  }
}
