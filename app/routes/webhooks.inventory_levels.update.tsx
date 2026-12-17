// Webhook Shopify « inventory_levels/update » : le stock d'un produit a changé.
// On recalcule le stock des packs qui le contiennent (rupture affichée sur la boutique).
import type { ActionFunctionArgs } from "react-router";
import { waitUntil } from "@vercel/functions";
import { authenticate } from "../shopify.server";
import { refreshPacksContaining } from "../models/inventory.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, payload } = await authenticate.webhook(request);
  const itemId = (payload as { inventory_item_id?: number }).inventory_item_id;

  if (admin && itemId) {
    // waitUntil garde la fonction Vercel en vie jusqu'à la fin du calcul.
    waitUntil((async () => {
      const response = await admin.graphql(
        `#graphql
        query ItemProduct($id: ID!) { inventoryItem(id: $id) { variant { product { id } } } }`,
        { variables: { id: `gid://shopify/InventoryItem/${itemId}` } },
      );
      const json = (await response.json()) as {
        data?: { inventoryItem: { variant: { product: { id: string } } | null } | null };
      };
      const productId = json.data?.inventoryItem?.variant?.product.id;
      if (productId) await refreshPacksContaining(admin, shop, productId);
    })().catch((error) => console.error(`[BOBW] stock item ${itemId} :`, error)));
  }
  return new Response(null, { status: 200 });
};
