// Page publique « Politique de confidentialité » (demandée pour la fiche App Store).
// Adresse : https://<ton-domaine>/privacy
import type { MetaFunction } from "react-router";

import styles from "../_index/styles.module.css";

// À REMPLIR avant la soumission à l'App Store.
const COMPANY = "BOBW";
const CONTACT_EMAIL = "support@exemple.com";
const UPDATED = "17 décembre 2026";

export const meta: MetaFunction = () => [
  { title: "BOBW Bundles – Politique de confidentialité / Privacy policy" },
];

export default function Privacy() {
  return (
    <div className={styles.index}>
      <div className={styles.content} style={{ textAlign: "left", maxWidth: 760 }}>
        <h1 className={styles.heading}>BOBW Bundles – Politique de confidentialité</h1>
        <p>Dernière mise à jour : {UPDATED}</p>

        <h2>Qui sommes-nous</h2>
        <p>
          BOBW Bundles est une application Shopify éditée par {COMPANY}. Elle permet aux
          marchands de créer des packs à partir de leurs produits et de répartir le prix du
          pack entre les produits.
        </p>

        <h2>Données que nous collectons</h2>
        <ul>
          <li>
            Informations sur la boutique : nom de domaine Shopify et jeton d’accès fourni par
            Shopify lors de l’installation.
          </li>
          <li>
            Informations sur les produits : identifiants, titres, variantes, prix et stocks des
            produits utilisés dans les packs.
          </li>
          <li>
            Les packs créés dans l’application (composition, prix, répartition), l’historique
            des modifications et le journal de synchronisation.
          </li>
        </ul>
        <p>
          L’application ne stocke <strong>aucune donnée personnelle de clients</strong>. Les
          rapports de ventes lisent les commandes directement dans Shopify au moment de
          l’affichage (produits, quantités, montants) et ne les enregistrent pas.
        </p>

        <h2>Utilisation des données</h2>
        <p>
          Ces données servent uniquement à faire fonctionner l’application : créer et mettre à
          jour les packs, calculer leur stock et répartir leur prix au paiement. Elles ne sont
          ni vendues, ni partagées avec des tiers, ni utilisées à des fins publicitaires.
        </p>

        <h2>Conservation et suppression</h2>
        <p>
          Les données sont conservées tant que l’application est installée. Après une
          désinstallation, Shopify nous envoie une demande d’effacement et toutes les données de
          la boutique sont supprimées de nos serveurs.
        </p>

        <h2>Vos droits</h2>
        <p>
          Conformément au RGPD, vous pouvez demander l’accès, la rectification ou la
          suppression de vos données en écrivant à{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>

        <hr style={{ margin: "2rem 0" }} />

        <h1 className={styles.heading}>BOBW Bundles – Privacy policy</h1>
        <p>Last updated: December 17, 2026</p>
        <p>
          BOBW Bundles is a Shopify app published by {COMPANY}. It lets merchants build
          bundles from their products and split the bundle price between those products.
        </p>
        <h2>Data we collect</h2>
        <ul>
          <li>Store information: the Shopify domain and the access token provided by Shopify.</li>
          <li>Product information: IDs, titles, variants, prices and stock of bundled products.</li>
          <li>Bundles created in the app, their edit history and the sync log.</li>
        </ul>
        <p>
          The app does <strong>not store any customer personal data</strong>. Sales reports read
          orders from Shopify when displayed and do not save them.
        </p>
        <h2>How we use data</h2>
        <p>
          Data is only used to run the app. It is never sold, shared with third parties or used
          for advertising.
        </p>
        <h2>Retention and deletion</h2>
        <p>
          Data is kept while the app is installed. After uninstalling, Shopify sends us an erasure
          request and all store data is deleted from our servers.
        </p>
        <h2>Your rights</h2>
        <p>
          To access, correct or delete your data, contact{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </div>
    </div>
  );
}
