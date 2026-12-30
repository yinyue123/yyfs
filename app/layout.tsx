import type { Metadata, Viewport } from "next";
// Apple devices use their own system font; everything else gets Inter, bundled so no internet is needed.
import "@fontsource-variable/inter";
import "./globals.css";

export const metadata: Metadata = {
  title: "yyfs",
  description: "Your files, photos and documents on your own server.",
  appleWebApp: { capable: true, title: "yyfs", statusBarStyle: "black-translucent" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content", themeColor: "#1c2a78" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
