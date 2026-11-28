import Link from "next/link";
import { content } from "@/lib/content";

export default function Footer() {
  return (
    <footer className="mt-24 bg-mud text-mustard-cream">
      <div className="container-x grid gap-10 py-14 sm:grid-cols-3">
        <div>
          <p className="font-heading text-3xl font-bold text-mustard">{content.brandName}</p>
          <p className="mt-3 max-w-xs text-sm text-mustard-cream/80">
            {content.footer.tagline}
          </p>
        </div>
        <div className="text-sm">
          <p className="mb-3 font-semibold text-white">{content.footer.shopHeading}</p>
          <ul className="space-y-2 text-mustard-cream/80">
            <li><Link href="/shop">All products</Link></li>
            <li><Link href="/shop?cat=Honey%20%26%20Sweeteners">Honey &amp; sweeteners</Link></li>
            <li><Link href="/shop?cat=Gift%20Hampers">Gift hampers</Link></li>
          </ul>
        </div>
        <div className="text-sm">
          <p className="mb-3 font-semibold text-white">{content.footer.contactHeading}</p>
          <ul className="space-y-2 text-mustard-cream/80">
            <li>{content.footer.email}</li>
            <li>{content.footer.hours}</li>
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10 py-5 text-center text-xs text-mustard-cream/60">
        © {new Date().getFullYear()} Dhone Organics · <a href="https://dozzi.in" className="text-mustard-cream/80 hover:text-mustard-cream">Built By Dozzi</a>
      </div>
    </footer>
  );
}
