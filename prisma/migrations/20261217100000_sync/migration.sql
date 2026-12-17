-- CreateTable
CREATE TABLE "SyncLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "bundleId" INTEGER,
    "bundleTitle" TEXT,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "needsAction" BOOLEAN NOT NULL DEFAULT false,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Bundle" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "priceMode" TEXT NOT NULL DEFAULT 'eur',
    "priceCents" INTEGER NOT NULL,
    "compareAtCents" INTEGER,
    "variantCount" INTEGER NOT NULL DEFAULT 1,
    "includeNewVariants" BOOLEAN NOT NULL DEFAULT true,
    "alert" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Bundle" ("compareAtCents", "createdAt", "id", "priceCents", "priceMode", "productId", "shop", "status", "title", "updatedAt", "variantCount") SELECT "compareAtCents", "createdAt", "id", "priceCents", "priceMode", "productId", "shop", "status", "title", "updatedAt", "variantCount" FROM "Bundle";
DROP TABLE "Bundle";
ALTER TABLE "new_Bundle" RENAME TO "Bundle";
CREATE UNIQUE INDEX "Bundle_productId_key" ON "Bundle"("productId");
CREATE INDEX "Bundle_shop_idx" ON "Bundle"("shop");
CREATE TABLE "new_BundleComponent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "bundleId" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "variantsJson" TEXT NOT NULL,
    "knownVariantsJson" TEXT NOT NULL DEFAULT '[]',
    "amountCents" INTEGER NOT NULL,
    "percent" REAL,
    CONSTRAINT "BundleComponent_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "Bundle" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_BundleComponent" ("amountCents", "bundleId", "id", "percent", "position", "productId", "productTitle", "quantity", "variantsJson") SELECT "amountCents", "bundleId", "id", "percent", "position", "productId", "productTitle", "quantity", "variantsJson" FROM "BundleComponent";
DROP TABLE "BundleComponent";
ALTER TABLE "new_BundleComponent" RENAME TO "BundleComponent";
CREATE INDEX "BundleComponent_bundleId_idx" ON "BundleComponent"("bundleId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "SyncLog_shop_createdAt_idx" ON "SyncLog"("shop", "createdAt");

