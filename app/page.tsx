import HeroImage from "@/components/HeroImage";
import MediaThumb from "@/components/MediaThumb";
import NewsletterForm from "@/components/NewsletterForm";
import Link from "next/link";
import ProductCard from "@/components/ProductCard";
import { getCategories, getProducts } from "@/lib/catalog";
import { content } from "@/lib/content";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [categories, products] = await Promise.all([
    getCategories(),
    getProducts(),
  ]);
  const best = products.filter((p) => p.bestseller).slice(0, 4);

  return (
    <>
      {/* Hero */}
      <section className="bg-mustard-cream">
        <div className="container-x grid items-center gap-10 py-16 md:grid-cols-2 md:py-24">
          <div>
            <span className="badge bg-white">{content.hero.badge}</span>
            <h1 className="mt-5 text-4xl font-bold leading-tight sm:text-5xl">
              {content.hero.title}
            </h1>
            <p className="mt-5 max-w-md text-lg text-mud">
              {content.hero.text}
            </p>
            <div className="mt-8 flex flex-wrap gap-4">
              <Link href="/shop" className="btn-primary">
                {content.hero.primaryButton}
              </Link>
              <Link href="/#why" className="btn-secondary">
                {content.hero.secondaryButton}
              </Link>
            </div>
          </div>
          <HeroImage />
        </div>
      </section>

      {/* Categories */}
      <section className="container-x pt-20">
        <h2 className="text-3xl font-bold">{content.sections.categories}</h2>
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {categories.map((c) => (
            <Link
              key={c.id}
              href={`/shop?cat=${encodeURIComponent(c.name)}`}
              className="card flex flex-col items-center gap-2 p-6 text-center transition hover:-translate-y-1 hover:bg-mustard-cream"
            >
              <MediaThumb
                src={c.image_url}
                alt={c.name}
                fallback={c.emoji}
                imgClassName="h-12 w-12 rounded-full object-cover"
                fallbackClassName="text-4xl"
              />
              <span className="text-sm font-semibold text-mud">{c.name}</span>
            </Link>
          ))}
        </div>
      </section>

      {/* Best sellers */}
      <section className="container-x pt-20">
        <div className="flex items-end justify-between">
          <h2 className="text-3xl font-bold">{content.sections.bestSellers}</h2>
          <Link href="/shop" className="text-sm font-semibold text-mud underline">
            {content.sections.viewAll}
          </Link>
        </div>
        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {best.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
        </div>
      </section>

      {/* Why Dhone */}
      <section id="why" className="mt-20 bg-mustard-cream py-16">
        <div className="container-x">
          <h2 className="text-center text-3xl font-bold">{content.sections.why}</h2>
          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {content.trust.map((t) => (
              <div key={t.title} className="card p-6 text-center">
                <div className="text-4xl">{t.icon}</div>
                <h3 className="mt-3 text-lg font-semibold">{t.title}</h3>
                <p className="mt-2 text-sm text-mud">{t.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Stories */}
      <section id="stories" className="container-x pt-20">
        <h2 className="text-3xl font-bold">{content.sections.stories}</h2>
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {content.stories.map((s) => (
            <figure key={s.name} className="card p-6">
              <p className="text-mud-deep">“{s.text}”</p>
              <figcaption className="mt-4 text-sm font-semibold text-mud">
                {s.name}
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      {/* Newsletter */}
      <section className="container-x pt-20">
        <div className="rounded-card bg-mustard px-6 py-12 text-center">
          <h2 className="text-3xl font-bold">{content.newsletter.title}</h2>
          <p className="mt-2 text-mud-deep">
            {content.newsletter.text}
          </p>
          <NewsletterForm
            placeholder={content.newsletter.placeholder}
            button={content.newsletter.button}
          />
        </div>
      </section>
    </>
  );
}
