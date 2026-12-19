// Reuse the locale rules across comparisons, including numeric episode names.
export const compareNames = new Intl.Collator(undefined, { numeric: true }).compare
export const naturalSort = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
