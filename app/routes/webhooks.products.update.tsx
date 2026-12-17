// Webhook Shopify « products/update » : un produit a changé (titre, variantes, statut…).
// On met à jour les bundles qui le contiennent.
import type { ActionFunctionArgs } from "react-router";
import { waitUntil } from "@vercel/functions";
import { authenticate } from "../shopify.server";
import { syncProductChanges } from "../models/sync.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, payload } = await authenticate.webhook(request);
  const productId = (payload as { admin_graphql_api_id?: string }).admin_graphql_api_id;

  if (admin && productId) {
    // Shopify attend une réponse rapide : la synchro continue en arrière-plan.
    // waitUntil garde la fonction Vercel en vie jusqu'à la fin de la synchro.
    waitUntil(
      syncProductChanges(admin, shop, productId).catch((error) =>
        console.error(`[BOBW] synchro ${productId} :`, error),
      ),
    );
  }
  return new Response(null, { status: 200 });
};
