-- « Choix au client » : un composant peut regrouper plusieurs produits au choix.
ALTER TABLE "BundleComponent" ADD COLUMN "isChoice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BundleComponent" ADD COLUMN "productIds" TEXT NOT NULL DEFAULT '';
