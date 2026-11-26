// ============================================================
//  DHONE: ALL WEBSITE IMAGES LIVE HERE
//
//  How to use:
//  1. Put your image files inside the  public/images/  folder
//     (products go in  public/images/products/).
//  2. Write the file name below, e.g.  "/images/products/honey.png"
//  3. Leave it as ""  (empty) to keep showing the emoji for now.
//
//  Tips: use .png, .jpg or .webp. Keep each file under 500 KB.
//  Product photos look best square (e.g. 800x800px).
// ============================================================

export const images = {
  // ---------- Home page big banner photo ----------
  hero: "/images/hero.png",

  // ---------- Category tiles on the home page ----------
  categories: {
    "Grains & Pulses": "",
    "Honey & Sweeteners": "",
    "Spices & Herbs": "",
    "Oils & Ghee": "",
    "Fruits & Vegetables": "",
    "Tea & Coffee": "",
    "Snacks & Dry Fruits": "",
    "Gift Hampers": "",
  } as Record<string, string>,

  // ---------- Product photos (name = product slug) ----------
  products: {
    "organic-brown-rice": "",        // e.g. "/images/products/organic-brown-rice.png"
    "wild-forest-honey": "",
    "cold-pressed-mustard-oil": "",
    "turmeric-powder": "",
    "a2-desi-ghee": "",
    "organic-toor-dal": "",
    "green-tea-leaves": "",
    "raw-almonds": "",
    "organic-jaggery": "",
    "baby-spinach": "",
    "black-pepper-whole": "",
    "dhone-welcome-hamper": "",
  } as Record<string, string>,
};

export const productImage = (slug: string) => images.products[slug] || "";
export const categoryImage = (name: string) => images.categories[name] || "";
