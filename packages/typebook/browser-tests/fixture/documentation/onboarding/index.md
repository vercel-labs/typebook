# Deliver a parcel

A `Parcel` carries its destination as an `Address`. `deliver` reads that
destination and returns a `Receipt`.

## Read the destination

The function keeps the address it reads in view:

<<< src/index.ts#deliver

## Sign for it

Whoever accepts the parcel signs the receipt. The courier keeps the receipt with
the parcel it describes.
