// Synchro de secours : chaque nuit, tous les bundles sont remis à jour,
// au cas où un webhook Shopify aurait été manqué.
// Sur Railway le serveur tourne en continu : un simple minuteur suffit.
import prisma from "./db.server";
import { unauthenticated } from "./shopify.server";
import { syncAll } from "./models/sync.server";

export async function runNightlySync() {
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
  return results;
}

const SYNC_HOUR_UTC = 3; // 3 h UTC = 4 h ou 5 h à Paris

declare global {
  // eslint-disable-next-line no-var
  var bobwCronStarted: boolean | undefined;
}

// Démarre le minuteur une seule fois, et seulement en production.
export function startNightlySync() {
  if (process.env.NODE_ENV !== "production" || global.bobwCronStarted) return;
  global.bobwCronStarted = true;

  let lastRunDay = "";
  setInterval(() => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() !== SYNC_HOUR_UTC || day === lastRunDay) return;
    lastRunDay = day;
    runNightlySync()
      .then((results) => console.log("[BOBW] synchro de nuit :", JSON.stringify(results)))
      .catch((error) => console.error("[BOBW] synchro de nuit :", error));
  }, 10 * 60 * 1000); // vérifie toutes les 10 minutes
}
