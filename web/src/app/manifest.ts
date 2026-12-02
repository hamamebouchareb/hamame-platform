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
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  };
}
