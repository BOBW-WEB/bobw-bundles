import type { Config } from "@react-router/dev/config";

// Hébergement sur Railway : serveur Node classique (react-router-serve), aucun preset.
export default {
  ssr: true,
} satisfies Config;
