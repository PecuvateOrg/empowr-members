import { suggestedProducts } from "@/lib/suggested-products";

export function SuggestedProducts() {
  return (
        <section className="mt-8 w-full min-w-0 max-w-full" aria-labelledby="suggested-products-heading">
          <p className="text-sm font-extrabold uppercase tracking-wide text-blue-dark mb-3">The Empowr Shop</p>
          <h2 id="suggested-products-heading" className="text-xl font-black text-black mb-3">Get ready for your skating journey.</h2>
          <p className="text-base text-mid leading-relaxed mb-6">Thinking about your own kit? Explore our recommended skates, a backpack for your sessions Empowr merch, maintenance tools and safety essentials. These are optional purchases; see the course information above for skate hire details.</p>
          <p id="suggested-products-help" className="text-sm text-mid mb-3">Swipe or scroll to explore all eight products. You can also tab through the links.</p>
          <div className="flex w-full min-w-0 max-w-full gap-4 overflow-x-auto overscroll-x-contain snap-x snap-proximity pb-4" tabIndex={0} role="region" aria-label="Suggested products" aria-describedby="suggested-products-help">
            {suggestedProducts.map((product) => (
              <a key={product.href} href={product.href} className="group w-64 max-w-full shrink-0 snap-start rounded-2xl border border-line bg-card overflow-hidden no-underline flex flex-col focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-dark hover:border-blue-dark transition-colors">
                <div className="h-40 bg-white p-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {product.image ? (
                    <img src={product.image} alt={product.name} width={600} height={450} loading="lazy" className="w-full h-full object-contain" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center rounded-xl bg-slate-50 text-6xl" role="img" aria-label={product.name}>
                      {"icon" in product ? product.icon : ""}
                    </div>
                  )}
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
          <p className="text-sm text-mid mt-4">Check the shop for product details, sizes, prices and availability. New essentials link to the shop search until individual product listings are confirmed.</p>
        </section>

  );
}
