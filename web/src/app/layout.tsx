import type { Metadata } from "next";
import { Fraunces, Manrope } from "next/font/google";
import { GoogleAnalytics } from "@next/third-parties/google";
import "./globals.css";
import { AuthProvider } from "@/context/AuthContext";
import { LanguageProvider } from "@/context/LanguageContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { AskHamameProvider, NetworkStatusBanner, ToastProvider } from "@/components";
import { EmailVerificationGate } from "@/components/auth/EmailVerificationGate";
import { CapacitorBridge } from "@/components/CapacitorBridge";
import { RouteProgressBar } from "@/components/RouteProgressBar";

const manrope = Manrope({
  variable: "--font-hamame-sans",
  subsets: ["latin"],
});

const fraunces = Fraunces({
  variable: "--font-hamame-display",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://hamame.app"),
  title: {
    default: "Hamame — Plateforme QCM Médecine & Résidanat Algérie",
    template: "%s | Hamame",
  },
  // Default locale is French (html lang="fr"); English copy lives beside it
  // wherever the object allows alternates. Per-locale titles would need
  // generateMetadata per route — LATER, not this change.
  description:
    "Plateforme algérienne de préparation aux examens médicaux, QCM et concours de Résidanat en médecine, pharmacie et médecine dentaire.",
  keywords: [
    "Hamame",
    "QCM médecine Algérie",
    "Résidanat Algérie",
    "concours résidanat",
    "externat médecine",
    "médecine dentaire",
    "pharmacie Algérie",
  ],
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Hamame — Plateforme QCM Médecine & Résidanat Algérie",
    description:
      "Plateforme algérienne de préparation aux examens médicaux, QCM et concours de Résidanat en médecine, pharmacie et médecine dentaire.",
    url: "https://hamame.app",
    type: "website",
    siteName: "Hamame",
    locale: "fr_DZ",
    alternateLocale: ["en_US"],
  },
  twitter: {
    card: "summary",
    title: "Hamame — Plateforme QCM Médecine & Résidanat Algérie",
    description: "Hamame — Algerian medical & Résidanat exam prep platform",
  },
  appleWebApp: {
    capable: true,
    title: "Hamame",
    statusBarStyle: "default",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const gaId = process.env.NEXT_PUBLIC_GA_ID?.trim();

  return (
    <html
      lang="fr"
      suppressHydrationWarning
      className={`${manrope.variable} ${fraunces.variable} h-full antialiased`}
    >
      <head>
        {/* Pre-paint theme: mirrors ThemeContext resolution (stored pick, else
            light) so visitors never flash the wrong theme. No secrets here. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("hamame_theme");var r=t==="dark"?"dark":t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=r;var s=localStorage.getItem("hamame_sidebar");document.documentElement.dataset.sidebar=s==="collapsed"?"collapsed":"open";}catch(e){}})();`,
          }}
        />
      </head>
      <body className="flex min-h-full min-w-0 flex-col font-sans">
        <AuthProvider>
          <LanguageProvider>
            <ThemeProvider>
              <ToastProvider>
                <RouteProgressBar />
                <CapacitorBridge />
                <NetworkStatusBanner />
                <EmailVerificationGate />
                <AskHamameProvider>{children}</AskHamameProvider>
              </ToastProvider>
            </ThemeProvider>
          </LanguageProvider>
        </AuthProvider>
        {gaId ? <GoogleAnalytics gaId={gaId} /> : null}
      </body>
    </html>
  );
}
