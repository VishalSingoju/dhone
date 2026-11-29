import Link from "next/link";

export const metadata = { title: "Order placed | Dhone" };

export default function OrderSuccess({
  searchParams,
}: {
  searchParams: { order?: string; email?: string };
}) {
  const orderNumber = searchParams.order;
  const emailFailed = searchParams.email === "failed";

  return (
    <div className="container-x py-24 text-center">
      <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-mustard text-5xl">
        ✓
      </div>
      <h1 className="mt-6 text-4xl font-bold">Thank you!</h1>
      {orderNumber && (
        <div className="mx-auto mt-5 max-w-sm rounded-2xl border border-mustard bg-mustard-cream px-6 py-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-mud/70">
            Order number
          </p>
          <p className="mt-1 font-heading text-2xl font-bold text-mud-deep">{orderNumber}</p>
        </div>
      )}
      <p className="mx-auto mt-3 max-w-md text-mud">
        {emailFailed
          ? "Your order is saved, but the confirmation email could not be sent right now. You can view your order status anytime in My orders."
          : "Your order has been recorded and a confirmation email is on its way."}
      </p>
      <div className="mt-8 flex justify-center gap-4">
        <Link href="/shop" className="btn-primary">
          Keep shopping
        </Link>
        <Link href="/account" className="btn-secondary">
          My orders
        </Link>
      </div>
    </div>
  );
}
