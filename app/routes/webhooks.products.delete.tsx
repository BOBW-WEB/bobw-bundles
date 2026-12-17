// Webhook Shopify « products/delete » : un produit a été supprimé.
import type { ActionFunctionArgs } from "react-router";
import { waitUntil } from "@vercel/functions";
import { authenticate } from "../shopify.server";
import { syncProductChanges } from "../models/sync.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, payload } = await authenticate.webhook(request);
  const id = (payload as { id?: number | string }).id;

  if (admin && id) {
    waitUntil(
      syncProductChanges(admin, shop, `gid://shopify/Product/${id}`).catch((error) =>
        console.error(`[BOBW] synchro suppression ${id} :`, error),
      ),
    );
  }
  return new Response(null, { status: 200 });
};
