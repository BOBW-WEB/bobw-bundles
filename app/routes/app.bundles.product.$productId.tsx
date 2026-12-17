// Ouvre le bundle à partir de l'identifiant du produit pack
// (utilisé par le bloc « BOBW Bundle » de la fiche produit Shopify).
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  // redirect de Shopify : garde les paramètres de l'app intégrée.
  const { session, redirect } = await authenticate.admin(request);
  const bundle = await prisma.bundle.findFirst({
    where: {
      shop: session.shop,
      productId: `gid://shopify/Product/${params.productId}`,
    },
  });
  return redirect(bundle ? `/app/bundles/${bundle.id}` : "/app");
};
