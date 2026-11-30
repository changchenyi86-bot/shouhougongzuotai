type IdentifiedCustomer = {potentialId?: number | null};

// A missing database identity makes the deduplicated count unknown, not zero.
export function customerCount(rows: IdentifiedCustomer[]): number | null {
 if (rows.some(row => !Number.isSafeInteger(row.potentialId))) return null;
 return new Set(rows.map(row => row.potentialId)).size;
}
