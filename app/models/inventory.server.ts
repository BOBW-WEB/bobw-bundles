// Stock du pack sur la boutique : chaque variante du pack reçoit un stock égal au
// produit le moins disponible (stock ÷ quantité dans le pack). Quand un produit manque,
// le pack s'affiche donc « épuisé » sur la boutique.
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import type { BundleMetafield } from "../lib/bundle-pricing";

type Admin = AdminApiContext;

/** Stock donné aux packs dont aucun produit n'a de suivi de stock. */
const UNLIMITED = 9999;

async function gql<T>(admin: Admin, query: string, variables?: Record<string, unknown>): Promise<T> {
  const response = await admin.graphql(query, { variables });
  const json = (await response.json()) as { data?: T; errors?: unknown };
  if (!json.data) throw new Error(`Erreur GraphQL : ${JSON.stringify(json.errors)}`);
  return json.data;
}

/** Recalcule et écrit le stock de toutes les variantes d'un pack. */
export async function refreshPackInventory(admin: Admin, packProductId: string) {
  const { location } = await gql<{ location: { id: string } | null }>(
    admin,
    `#graphql
    query PrimaryLocation { location { id } }`,
  );
  if (!location) return { updated: 0 };

  const { product } = await gql<{
    product: {
      variants: {
        nodes: {
          id: string;
          inventoryPolicy: "DENY" | "CONTINUE";
          inventoryItem: {
            id: string;
            tracked: boolean;
            inventoryLevel: { quantities: { quantity: number }[] } | null;
          };
          bundle: { jsonValue: BundleMetafield | null } | null;
        }[];
      };
    } | null;
  }>(
    admin,
    `#graphql
    query PackInventory($id: ID!, $location: ID!) {
      product(id: $id) {
        variants(first: 250) {
          nodes {
            id
            inventoryPolicy
            inventoryItem {
              id
              tracked
              inventoryLevel(locationId: $location) { quantities(names: ["available"]) { quantity } }
            }
            bundle: metafield(namespace: "$app", key: "bundle") { jsonValue }
          }
        }
      }
    }`,
    { id: packProductId, location: location.id },
  );
  const variants = (product?.variants.nodes ?? []).filter((v) => v.bundle?.jsonValue?.components?.length);
  if (variants.length === 0) return { updated: 0 };

  // Stock des produits composants (tous emplacements)
  const componentIds = [...new Set(variants.flatMap((v) => v.bundle!.jsonValue!.components.map((c) => c.id)))];
  const stock = new Map<string, number | null>();
  for (let i = 0; i < componentIds.length; i += 250) {
    const data = await gql<{
      nodes: ({ id: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean } } | null)[];
    }>(
      admin,
      `#graphql
      query ComponentInventory($ids: [ID!]!) {
        nodes(ids: $ids) { ... on ProductVariant { id inventoryQuantity inventoryItem { tracked } } }
      }`,
      { ids: componentIds.slice(i, i + 250) },
    );
    for (const n of data.nodes) {
      if (n && "id" in n) stock.set(n.id, n.inventoryItem.tracked ? Math.max(0, n.inventoryQuantity ?? 0) : null);
    }
  }

  // Disponibilité de chaque variante du pack (null = illimité)
  const targets = variants.map((v) => {
    let min: number | null = null;
    for (const c of v.bundle!.jsonValue!.components) {
      if (!stock.has(c.id)) return { v, qty: 0 as number | null }; // produit supprimé
      const s = stock.get(c.id);
      if (s === null || s === undefined) continue;
      const packs = Math.floor(s / Math.max(1, c.qty));
      min = min === null ? packs : Math.min(min, packs);
    }
    return { v, qty: min };
  });
  const allUnlimited = targets.every((t) => t.qty === null);

  // Suivi du stock + « ne pas vendre en rupture »
  const toUpdate = targets
    .filter(({ v }) => (allUnlimited ? v.inventoryItem.tracked : !v.inventoryItem.tracked || v.inventoryPolicy !== "DENY"))
    .map(({ v }) => ({
      id: v.id,
      inventoryPolicy: allUnlimited ? "CONTINUE" : "DENY",
      inventoryItem: { tracked: !allUnlimited },
    }));
  if (toUpdate.length > 0) {
    await gql(
      admin,
      `#graphql
      mutation TrackPack($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { message } }
      }`,
      { productId: packProductId, variants: toUpdate },
    );
  }
  if (allUnlimited) return { updated: toUpdate.length };

  // Écrit les quantités
  let updated = 0;
  for (const { v, qty } of targets) {
    const target = qty ?? UNLIMITED;
    const level = v.inventoryItem.inventoryLevel;
    if (!level) {
      await gql(
        admin,
        `#graphql
        mutation ActivatePack($item: ID!, $location: ID!, $available: Int, $key: String!) {
          inventoryActivate(inventoryItemId: $item, locationId: $location, available: $available) @idempotent(key: $key) {
            userErrors { message }
          }
        }`,
        { item: v.inventoryItem.id, location: location.id, available: target, key: crypto.randomUUID() },
      );
      updated++;
      continue;
    }
    const current = level.quantities[0]?.quantity ?? 0;
    if (current === target) continue;
    await gql(
      admin,
      `#graphql
      mutation SetPackStock($input: InventorySetQuantitiesInput!, $key: String!) {
        inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { message } }
      }`,
      {
        input: {
          name: "available",
          reason: "correction",
          quantities: [
            { inventoryItemId: v.inventoryItem.id, locationId: location.id, quantity: target, changeFromQuantity: current },
          ],
        },
        key: crypto.randomUUID(),
      },
    );
    updated++;
  }
  return { updated };
}

/** Filtre Prisma : composants qui utilisent ce produit (directement ou dans un « choix au client »). */
export function componentUsesProduct(productId: string) {
  return { OR: [{ productId }, { productIds: { contains: `,${productId},` } }] };
}

/** Recalcule le stock des packs qui contiennent ce produit. */
export async function refreshPacksContaining(admin: Admin, shop: string, componentProductId: string) {
  const bundles = await prisma.bundle.findMany({
    where: { shop, components: { some: componentUsesProduct(componentProductId) } },
    select: { productId: true },
  });
  for (const b of bundles) await refreshPackInventory(admin, b.productId);
  return bundles.length;
}

/** Recalcule le stock de tous les packs de la boutique. */
export async function refreshAllPacks(admin: Admin, shop: string) {
  const bundles = await prisma.bundle.findMany({ where: { shop }, select: { productId: true } });
  for (const b of bundles) {
    try {
      await refreshPackInventory(admin, b.productId);
    } catch (error) {
      console.error(`[BOBW] stock ${b.productId} :`, error);
    }
  }
  return bundles.length;
}
