// Webhooks RGPD obligatoires pour l'App Store :
//  - customers/data_request : un client demande ses données
//  - customers/redact       : un client demande l'effacement de ses données
//  - shop/redact            : 48 h après la désinstallation, effacer les données de la boutique
// BOBW Bundles ne stocke aucune donnée client (seulement les bundles du marchand),
// donc les deux premiers n'ont rien à renvoyer ni à effacer.
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { eraseShopData } from "../models/gdpr.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  // Vérifie la signature HMAC : renvoie 401 automatiquement si elle est fausse.
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`[BOBW] webhook RGPD ${topic} pour ${shop}`);

  if (topic === "SHOP_REDACT" || String(topic) === "shop/redact") {
    await eraseShopData(shop);
  }
  return new Response(null, { status: 200 });
};
