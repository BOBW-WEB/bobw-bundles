// Petite route de données : produits d'une collection (pour le filtre de la liste des bundles).
import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { getCollectionProductIds } from "../models/catalog.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return { id: null, productIds: [] as string[] };
  return { id, productIds: await getCollectionProductIds(admin, id) };
};
