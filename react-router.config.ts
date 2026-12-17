import type { Config } from "@react-router/dev/config";
import { vercelPreset } from "@vercel/react-router/vite";

// Déploiement sur Vercel (le preset n'a aucun effet sur « shopify app dev »).
export default {
  ssr: true,
  presets: [vercelPreset()],
} satisfies Config;
