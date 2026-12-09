import type { Metadata, Viewport } from "next";
import "./globals.css";

const googleFontsUrl =
  "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Manrope:wght@400;500;600;700&family=Sora:wght@500;600;700&display=swap";

export const metadata: Metadata = {
  title: "Facility Ops Agent",
  description: "Facility operations dashboard and chat agent for a single site",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link href={googleFontsUrl} rel="stylesheet" />
      </head>
      <body className="flex min-h-full min-h-dvh flex-col overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}