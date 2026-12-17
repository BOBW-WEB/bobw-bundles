// Listes pour les filtres : collections, tags et vendeurs de la boutique.
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

type Admin = AdminApiContext;

export type CatalogFilters = {
  collections: { id: string; title: string }[];
  tags: string[];
  vendors: string[];
};

async function gql<T>(admin: Admin, query: string, variables?: Record<string, unknown>) {
  const response = await admin.graphql(query, { variables });
  const json = (await response.json()) as { data?: T; errors?: unknown };
  if (json.errors) throw new Error(`Erreur GraphQL : ${JSON.stringify(json.errors)}`);
  return json.data as T;
}

/** Collections, tags et vendeurs (250 premiers de chaque, triés par nom). */
export async function getCatalogFilters(admin: Admin): Promise<CatalogFilters> {
  try {
    const data = await gql<{
      collections: { nodes: { id: string; title: string }[] };
      productTags: { nodes: string[] };
      productVendors: { nodes: string[] };
    }>(
      admin,
      `#graphql
      query CatalogFilters {
        collections(first: 250, sortKey: TITLE) { nodes { id title } }
        productTags(first: 250) { nodes }
        productVendors(first: 250) { nodes }
      }`,
    );
    const sortFr = (a: string, b: string) => a.localeCompare(b, "fr");
    return {
      collections: data.collections.nodes,
      tags: [...data.productTags.nodes].sort(sortFr),
      vendors: [...data.productVendors.nodes].sort(sortFr),
    };
  } catch (error) {
    console.error("[BOBW] filtres catalogue :", error);
    return { collections: [], tags: [], vendors: [] };
  }
}

/** Identifiants des produits d'une collection (jusqu'à 2 500). */
export async function getCollectionProductIds(admin: Admin, collectionId: string): Promise<string[]> {
  const ids: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const data: {
      collection: {
        products: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
      } | null;
    } = await gql(
      admin,
      `#graphql
      query CollectionProducts($id: ID!, $after: String) {
        collection(id: $id) {
          products(first: 250, after: $after) {
            nodes { id }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: collectionId, after },
    );
    const products = data.collection?.products;
    if (!products) break;
    ids.push(...products.nodes.map((n) => n.id));
    if (!products.pageInfo.hasNextPage) break;
    after = products.pageInfo.endCursor;
  }
  return ids;
}
