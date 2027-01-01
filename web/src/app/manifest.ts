import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Hamame — Préparation Médecine & Résidanat",
    short_name: "Hamame",
    description:
      "Plateforme algérienne de préparation aux examens médicaux, QCM et concours de Résidanat en médecine, pharmacie et médecine dentaire.",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#0a0e17",
    theme_color: "#2563eb",
    icons: [
      {
        src: "/pwa-icon.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any maskable" as unknown as "any",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  };
}
