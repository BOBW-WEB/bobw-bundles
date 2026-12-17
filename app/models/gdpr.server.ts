// RGPD : effacement de toutes les données d'une boutique (webhook shop/redact).
import db from "../db.server";

export async function eraseShopData(shop: string) {
  await db.$transaction([
    db.bundleComponent.deleteMany({ where: { bundle: { shop } } }),
    db.bundle.deleteMany({ where: { shop } }),
    db.bundleHistory.deleteMany({ where: { shop } }),
    db.syncLog.deleteMany({ where: { shop } }),
    db.session.deleteMany({ where: { shop } }),
  ]);
}
