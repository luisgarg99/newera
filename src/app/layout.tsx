import type { Metadata, Viewport } from "next";
import { Chakra_Petch, IBM_Plex_Sans } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const chakra = Chakra_Petch({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-chakra",
  display: "swap",
});

const plex = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-plex",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Ranking de experiencia · Grind Hero Endora (PvP)",
  description:
    "Monitor no oficial de Grind Hero en el servidor Endora (PvP): ranking de EXP por hora cada 5 minutos, experiencia diaria, semanal y mensual por jugador y ranking interno de gremios.",
};

export const viewport: Viewport = {
  themeColor: "#0c0e11",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" className={`${chakra.variable} ${plex.variable}`}>
      <body className="font-sans text-fg antialiased">{children}</body>
    </html>
  );
}
