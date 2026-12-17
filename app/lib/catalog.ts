// Utilisé par l'écran (navigateur) : filtre du sélecteur de produits Shopify.

/** Texte de recherche Shopify pour le sélecteur de produits (ex. collection_id:123 AND vendor:"Acme"). */
export function productSearchQuery(f: { collectionId?: string; tag?: string; vendor?: string }) {
  const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const parts: string[] = [];
  if (f.collectionId) parts.push(`collection_id:${f.collectionId.split("/").pop()}`);
  if (f.tag) parts.push(`tag:${quote(f.tag)}`);
  if (f.vendor) parts.push(`vendor:${quote(f.vendor)}`);
  return parts.join(" AND ");
}
