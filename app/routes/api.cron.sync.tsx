// Lancement manuel de la synchro de nuit (la synchro automatique est dans app/cron.server.ts).
// Protégée par CRON_SECRET : envoyer « Authorization: Bearer <CRON_SECRET> ».
import type { LoaderFunctionArgs } from "react-router";
import { runNightlySync } from "../cron.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Non autorisé", { status: 401 });
  }
  const results = await runNightlySync();
  return Response.json({ shops: results.length, results });
};
