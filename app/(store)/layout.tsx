import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { getSessionUser } from "@/lib/supabase/server";

export default async function StoreLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await getSessionUser();

  return (
    <>
      <Header isSignedIn={Boolean(user)} />
      <main>{children}</main>
      <Footer />
    </>
  );
}
