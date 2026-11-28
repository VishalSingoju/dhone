-- Seed initial categories, products, and multi-size variants from lib/products.ts
-- Idempotent: safe to re-run in Supabase SQL Editor.

insert into public.categories (name, slug, emoji, sort_order) values
  ('Grains & Pulses', 'grains-and-pulses', '🌾', 1),
  ('Honey & Sweeteners', 'honey-and-sweeteners', '🍯', 2),
  ('Spices & Herbs', 'spices-and-herbs', '🌿', 3),
  ('Oils & Ghee', 'oils-and-ghee', '🫒', 4),
  ('Fruits & Vegetables', 'fruits-and-vegetables', '🥕', 5),
  ('Tea & Coffee', 'tea-and-coffee', '🍵', 6),
  ('Snacks & Dry Fruits', 'snacks-and-dry-fruits', '🥜', 7),
  ('Gift Hampers', 'gift-hampers', '🎁', 8)
on conflict (slug) do update
  set name = excluded.name, emoji = excluded.emoji, sort_order = excluded.sort_order;

with cat as (select id, name from public.categories)
insert into public.products (slug, name, description, category_id, origin, certification, tags, emoji, bestseller, status)
select p.slug, p.name, p.description, cat.id, p.origin, p.certification, p.tags, p.emoji, p.bestseller, 'active'
from (values
  ('organic-brown-rice', 'Organic Brown Rice', 'Whole-grain brown rice, unpolished and naturally nutty. Grown without synthetic pesticides and packed within days of milling.', 'Grains & Pulses', 'Telangana', 'India Organic', array['vegan','gluten-free'], '🍚', true),
  ('wild-forest-honey', 'Wild Forest Honey', 'Raw, unfiltered honey harvested sustainably from wild forest hives. Thick, golden and full of floral depth.', 'Honey & Sweeteners', 'Nilgiri forests', 'USDA Organic', array['raw','sugar-free'], '🍯', true),
  ('cold-pressed-mustard-oil', 'Cold-Pressed Mustard Oil', 'Traditionally cold-pressed from organic mustard seeds. Bold aroma, ideal for everyday cooking and pickles.', 'Oils & Ghee', 'Rajasthan', 'India Organic', array['vegan','cold-pressed'], '🫒', true),
  ('turmeric-powder', 'Turmeric Powder', 'High-curcumin turmeric, sun-dried and stone-ground. Vivid golden colour and earthy flavour.', 'Spices & Herbs', 'Erode, Tamil Nadu', 'India Organic', array['vegan','gluten-free'], '🌿', true),
  ('a2-desi-ghee', 'A2 Desi Ghee', 'Slow-simmered, bilona-method ghee from grass-fed A2 cows. Rich, grainy and aromatic.', 'Oils & Ghee', 'Gir farms, Gujarat', 'India Organic', array['grass-fed','gluten-free'], '🧈', false),
  ('organic-toor-dal', 'Organic Toor Dal', 'Unpolished split pigeon peas that cook soft and creamy. A protein-rich daily staple.', 'Grains & Pulses', 'Maharashtra', 'India Organic', array['vegan','high-protein'], '🫘', false),
  ('green-tea-leaves', 'Himalayan Green Tea', 'Hand-plucked whole leaves with a fresh, gentle sweetness. Brews a clear, light cup.', 'Tea & Coffee', 'Darjeeling', 'EU Organic', array['vegan','antioxidant-rich'], '🍵', true),
  ('raw-almonds', 'Raw California Almonds', 'Crunchy, unroasted almonds. A clean snack for mornings, baking or overnight soaking.', 'Snacks & Dry Fruits', 'California', 'USDA Organic', array['vegan','gluten-free'], '🥜', false),
  ('organic-jaggery', 'Organic Jaggery Blocks', 'Unrefined cane jaggery with a deep caramel taste. A mineral-rich alternative to white sugar.', 'Honey & Sweeteners', 'Kolhapur', 'India Organic', array['vegan','unrefined'], '🟤', false),
  ('baby-spinach', 'Baby Spinach Bunch', 'Tender leaves harvested the morning of dispatch. Perfect for salads, smoothies and sautés.', 'Fruits & Vegetables', 'Local farm, 40 km away', 'India Organic', array['vegan','fresh'], '🥬', false),
  ('black-pepper-whole', 'Whole Black Pepper', 'Plump, pungent peppercorns from shade-grown vines. Grind fresh for the best aroma.', 'Spices & Herbs', 'Wayanad, Kerala', 'India Organic', array['vegan','gluten-free'], '⚫', false),
  ('dhone-welcome-hamper', 'Dhone Welcome Hamper', 'A hand-packed box with honey, tea, almonds, jaggery, turmeric and rice. A thoughtful gift in eco packaging.', 'Gift Hampers', 'Curated by Dhone', 'Mixed organic', array['gift','eco-packaging'], '🎁', true)
) as p(slug, name, description, cat_name, origin, certification, tags, emoji, bestseller)
join cat on cat.name = p.cat_name
on conflict (slug) do update
  set name = excluded.name,
      description = excluded.description,
      category_id = excluded.category_id,
      origin = excluded.origin,
      certification = excluded.certification,
      tags = excluded.tags,
      emoji = excluded.emoji,
      bestseller = excluded.bestseller;

-- Seed two pack sizes per product (prices in paise; adjust INR prices in /admin)
with prod as (select id, slug from public.products)
insert into public.product_variants (product_id, sku, unit, price_paise, stock_qty, low_stock_at, sort_order)
select prod.id, v.sku, v.unit, v.price_paise, v.stock_qty, v.low_stock_at, v.sort_order
from (values
  ('organic-brown-rice', 'DH-RICE-1KG', '1 kg', 10000, 30, 5, 1),
  ('organic-brown-rice', 'DH-RICE-2KG', '2 kg', 19000, 15, 5, 2),
  ('wild-forest-honey', 'DH-HONEY-500G', '500 g', 1290, 25, 5, 1),
  ('wild-forest-honey', 'DH-HONEY-1KG', '1 kg', 2400, 12, 4, 2),
  ('cold-pressed-mustard-oil', 'DH-OIL-1L', '1 L', 980, 20, 5, 1),
  ('cold-pressed-mustard-oil', 'DH-OIL-2L', '2 L', 1850, 10, 3, 2),
  ('turmeric-powder', 'DH-TURM-200G', '200 g', 420, 40, 8, 1),
  ('turmeric-powder', 'DH-TURM-500G', '500 g', 950, 20, 5, 2),
  ('a2-desi-ghee', 'DH-GHEE-500ML', '500 ml', 1850, 18, 5, 1),
  ('a2-desi-ghee', 'DH-GHEE-1L', '1 L', 3500, 8, 3, 2),
  ('organic-toor-dal', 'DH-DAL-1KG', '1 kg', 590, 35, 6, 1),
  ('organic-toor-dal', 'DH-DAL-2KG', '2 kg', 1120, 15, 5, 2),
  ('green-tea-leaves', 'DH-TEA-100G', '100 g', 840, 25, 5, 1),
  ('green-tea-leaves', 'DH-TEA-250G', '250 g', 1950, 12, 4, 2),
  ('raw-almonds', 'DH-ALM-500G', '500 g', 1120, 22, 5, 1),
  ('raw-almonds', 'DH-ALM-1KG', '1 kg', 2100, 10, 4, 2),
  ('organic-jaggery', 'DH-JAG-500G', '500 g', 360, 30, 6, 1),
  ('organic-jaggery', 'DH-JAG-1KG', '1 kg', 680, 15, 5, 2),
  ('baby-spinach', 'DH-SPIN-250G', '250 g', 250, 4, 5, 1),
  ('baby-spinach', 'DH-SPIN-500G', '500 g', 480, 8, 5, 2),
  ('black-pepper-whole', 'DH-PEP-100G', '100 g', 550, 28, 5, 1),
  ('black-pepper-whole', 'DH-PEP-250G', '250 g', 1280, 12, 4, 2),
  ('dhone-welcome-hamper', 'DH-HAMP-6', '6 items', 2900, 10, 3, 1),
  ('dhone-welcome-hamper', 'DH-HAMP-10', '10 items', 4500, 6, 2, 2)
) as v(slug, sku, unit, price_paise, stock_qty, low_stock_at, sort_order)
join prod on prod.slug = v.slug
on conflict (sku) do nothing;
