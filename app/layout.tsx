import type { Metadata, Viewport } from "next";
import {
  Chakra_Petch,
  Inter,
  JetBrains_Mono,
  Orbitron,
  Saira_Semi_Condensed,
} from "next/font/google";
import { AuthGate } from "@/components/AuthGate";
import { HudThemeProvider } from "@/components/HudThemeProvider";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const chakraPetch = Chakra_Petch({
  variable: "--font-chakra-petch",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

const saira = Saira_Semi_Condensed({
  variable: "--font-saira",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

const orbitron = Orbitron({
  variable: "--font-orbitron",
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "ULTRON — Personal Voice AI",
  description:
    "Personal futuristic voice AI assistant for Piyush (SYBSc CS & EMPOWERLIFE4U).",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ULTRON",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#00e5ff",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${chakraPetch.variable} ${saira.variable} ${jetbrainsMono.variable} ${orbitron.variable} dark h-full antialiased`}
    >
      <body className="ultron-grid-bg min-h-full bg-[#03060c] text-[#f4f4f8] font-sans selection:bg-cyan-400/30 selection:text-white">
        <HudThemeProvider>
          <AuthGate>{children}</AuthGate>
        </HudThemeProvider>
      </body>
    </html>
  );
}
