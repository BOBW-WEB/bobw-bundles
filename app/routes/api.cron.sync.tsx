// Synchro de secours, lancée chaque nuit par Vercel Cron (voir vercel.json).
// Si un webhook a été manqué, les bundles sont quand même remis à jour.
// Protégée par CRON_SECRET (Vercel envoie « Authorization: Bearer <CRON_SECRET> »).
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { syncAll } from "../models/sync.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Non autorisé", { status: 401 });
  }

  const shops = await prisma.bundle.findMany({ distinct: ["shop"], select: { shop: true } });
  const results: { shop: string; ok: boolean; error?: string }[] = [];
  for (const { shop } of shops) {
    try {
      const { admin } = await unauthenticated.admin(shop);
      await syncAll(admin, shop);
      results.push({ shop, ok: true });
    } catch (error) {
      results.push({ shop, ok: false, error: (error as Error).message });
    }
  }
  return Response.json({ shops: results.length, results });
};
