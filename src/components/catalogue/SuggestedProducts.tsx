import { suggestedProducts } from "@/lib/suggested-products";

export function SuggestedProducts({ masterclass = false }: { masterclass?: boolean } = {}) {
  return (
        <section className="mt-8 w-full min-w-0 max-w-full" aria-labelledby="suggested-products-heading">
          <p className="text-sm font-extrabold uppercase tracking-wide text-blue-dark mb-3">The Empowr Shop</p>
          <h2 id="suggested-products-heading" className="text-xl font-black text-black mb-3">{masterclass ? "Kit for your masterclass" : "Products we recommend for this course"}</h2>
          <p className="text-base text-mid leading-relaxed mb-6">{masterclass ? "Browse quad skates and accessories from the Empowr Shop. Check the What to bring section for the kit you need on the day." : "We believe every skater should have their own skates to practise and build confidence. A T-tool helps with adjustments, a skate bag keeps your kit together, and jam plugs are a great option for exploring new moves, especially in Part 2."}</p>
          <p id="suggested-products-help" className="text-sm text-mid mb-3">Swipe or scroll to explore all seven products. You can also tab through the links.</p>
          <div className="flex w-full min-w-0 max-w-full gap-4 overflow-x-auto overscroll-x-contain snap-x snap-proximity pb-4" tabIndex={0} role="region" aria-label="Suggested products" aria-describedby="suggested-products-help">
            {/* Keep each absolute sr-only label inside its card so offscreen cards cannot widen the page. */}
            {suggestedProducts.map((product) => (
              <a key={product.href} href={product.href} className="group relative w-64 max-w-full shrink-0 snap-start rounded-2xl border border-line bg-card overflow-hidden no-underline flex flex-col focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-dark hover:border-blue-dark transition-colors">
                <div className="h-40 bg-white p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={product.image} alt={product.name} width={600} height={450} loading="lazy" className="w-full h-full object-contain" />
                </div>
                <div className="p-5 flex flex-col flex-1">
                  <p className="text-sm font-extrabold text-blue-dark mb-2">{product.label}</p>
                  <h3 className="text-lg font-black text-black mb-2">{product.name}</h3>
                  <p className="text-base text-mid leading-relaxed mb-4 flex-1">{product.description}</p>
                  <span className="text-base font-extrabold text-blue-dark underline underline-offset-4 group-hover:decoration-2">Explore in shop<span className="sr-only">: {product.name}</span></span>
                </div>
              </a>
            ))}
          </div>
          <p className="text-sm text-mid mt-4">Current sizes, colours, prices and availability are shown on each product page.</p>
        </section>

  );
}
