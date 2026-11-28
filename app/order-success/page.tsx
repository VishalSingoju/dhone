import Link from "next/link";

export const metadata = { title: "Order placed | Dhone" };

export default function OrderSuccess({
  searchParams,
}: {
  searchParams: { order?: string };
}) {
  const orderNumber = searchParams.order;

  return (
    <div className="container-x py-24 text-center">
      <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-mustard text-5xl">
        ✓
      </div>
      <h1 className="mt-6 text-4xl font-bold">Thank you!</h1>
      {orderNumber && (
        <p className="mt-3 text-lg font-semibold text-mud">
          Order number: {orderNumber}
        </p>
      )}
      <p className="mx-auto mt-3 max-w-md text-mud">
        Your order has been recorded and a confirmation email is on its way.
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
