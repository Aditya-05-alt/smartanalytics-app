/** Media Cost dealers currently enabled in the product. */
export const ACTIVE_MEDIA_COST_SLUGS = ['al-rv-sales'] as const;

export function isActiveMediaCostSlug(slug: string | null | undefined): boolean {
  return !!slug && (ACTIVE_MEDIA_COST_SLUGS as readonly string[]).includes(slug);
}
