type PriceFields = { price?: number; priceTRY?: number };

/**
 * `price` replaced `priceTRY`, but older code still uses the old name. These
 * keep both fields equal, whichever one was written. `price` wins if they differ.
 */
export function withBothPriceNames(row: PriceFields): PriceFields {
  const price = row.price ?? row.priceTRY;
  return price === undefined ? {} : { price, priceTRY: price };
}

/** The extra changes needed to keep both fields equal after an update. */
export function mirroredPriceChanges(changes: PriceFields): PriceFields | undefined {
  if (!("price" in changes) && !("priceTRY" in changes)) return undefined;
  const price = changes.price ?? changes.priceTRY;
  return { price, priceTRY: price };
}
