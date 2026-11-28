import type { Metadata } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import { CartProvider } from "@/components/CartProvider";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { content } from "@/lib/content";
import { getSessionUser } from "@/lib/supabase/server";

const heading = Fraunces({ subsets: ["latin"], variable: "--font-heading" });
const body = Inter({ subsets: ["latin"], variable: "--font-body" });

export const metadata: Metadata = {
  title: content.siteTitle,
  description: content.siteDescription,
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, profile } = await getSessionUser();

  return (
    <html lang="en" className={`${heading.variable} ${body.variable}`}>
      <body>
        <CartProvider>
          <Header
            isSignedIn={Boolean(user)}
            isAdmin={profile?.role === "admin"}
          />
          <main>{children}</main>
          <Footer />
        </CartProvider>
      </body>
    </html>
  );
}
