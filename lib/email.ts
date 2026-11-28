import { Resend } from "resend";
import { formatPaise } from "./catalog";
import { createAdminClient } from "./supabase/admin";
import { hasAdminConfig } from "./supabase/config";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type OrderEmailRow = {
  id: string;
  order_number: string;
  customer_email: string;
  customer_name: string;
  shipping_address: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
  };
  subtotal_paise: number;
  delivery_paise: number;
  total_paise: number;
  order_items: {
    product_name: string;
    unit: string;
    qty: number;
    price_paise: number;
  }[];
};

export async function sendOrderConfirmation(orderId: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  if (!hasAdminConfig()) {
    return { ok: false, error: "Supabase admin config missing" };
  }

  const admin = createAdminClient();
  const { data: order, error: fetchErr } = await admin
    .from("orders")
    .select(
      "id, order_number, customer_email, customer_name, shipping_address, subtotal_paise, delivery_paise, total_paise, order_items(product_name, unit, qty, price_paise)"
    )
    .eq("id", orderId)
    .single();

  if (fetchErr || !order) {
    return { ok: false, error: fetchErr?.message ?? "Order not found" };
  }

  const o = order as unknown as OrderEmailRow;
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || "Dhone <onboarding@resend.dev>";

  if (!apiKey) {
    const errMsg = "RESEND_API_KEY is not configured";
    await admin.from("email_logs").insert({
      order_id: o.id,
      recipient: o.customer_email,
      template: "order_confirmation",
      status: "failed",
      error: errMsg,
    });
    return { ok: false, error: errMsg };
  }

  const rowsHtml = o.order_items
    .map(
      (it) => `
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #f0e4b8;">
          ${escapeHtml(it.product_name)} <span style="color:#6B4A2F;">(${escapeHtml(it.unit)})</span> × ${it.qty}
        </td>
        <td style="padding:8px 0;border-bottom:1px solid #f0e4b8;text-align:right;font-weight:600;">
          ${escapeHtml(formatPaise(it.price_paise * it.qty))}
        </td>
      </tr>`
    )
    .join("");

  const addr = o.shipping_address ?? {};
  const addressLine = [addr.line1, addr.line2, addr.city, addr.state, addr.postalCode]
    .filter(Boolean)
    .map((part) => escapeHtml(String(part)))
    .join(", ");

  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/+$/, "");
  const html = `
  <div style="background:#FFFCF2;padding:24px;font-family:system-ui,sans-serif;color:#3B2A1A;">
    <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #FFF6D6;">
      <div style="background:#E1AD01;padding:20px 24px;">
        <h1 style="margin:0;font-size:22px;color:#3B2A1A;">Dhone · Order Confirmed</h1>
        <p style="margin:4px 0 0;font-size:14px;color:#3B2A1A;">Order ${escapeHtml(o.order_number)}</p>
      </div>
      <div style="padding:24px;">
        <p style="margin-top:0;">Hi ${escapeHtml(o.customer_name)}, thank you for ordering from Dhone.</p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin:16px 0;">
          ${rowsHtml}
          <tr>
            <td style="padding:10px 0 4px;color:#6B4A2F;">Subtotal</td>
            <td style="padding:10px 0 4px;text-align:right;">${escapeHtml(formatPaise(o.subtotal_paise))}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#6B4A2F;">Delivery</td>
            <td style="padding:4px 0;text-align:right;">${o.delivery_paise === 0 ? "Free" : escapeHtml(formatPaise(o.delivery_paise))}</td>
          </tr>
          <tr>
            <td style="padding:10px 0 0;font-size:16px;font-weight:700;">Total</td>
            <td style="padding:10px 0 0;font-size:16px;font-weight:700;text-align:right;">${escapeHtml(formatPaise(o.total_paise))}</td>
          </tr>
        </table>
        <div style="background:#FFF6D6;border-radius:12px;padding:12px 16px;font-size:13px;color:#6B4A2F;">
          <strong>Delivery address:</strong><br/>${addressLine}
        </div>
        <p style="margin:20px 0 0;font-size:13px;color:#6B4A2F;">
          View your orders anytime at <a href="${escapeHtml(siteUrl)}/account" style="color:#3B2A1A;font-weight:600;">${escapeHtml(siteUrl)}/account</a>.
        </p>
      </div>
    </div>
  </div>`;

  try {
    const resend = new Resend(apiKey);
    const { data, error } = await resend.emails.send({
      from,
      to: o.customer_email,
      subject: `Dhone order ${o.order_number} confirmed`,
      html,
    });

    if (error) {
      await admin.from("email_logs").insert({
        order_id: o.id,
        recipient: o.customer_email,
        template: "order_confirmation",
        status: "failed",
        error: error.message,
      });
      return { ok: false, error: error.message };
    }

    await admin.from("email_logs").insert({
      order_id: o.id,
      recipient: o.customer_email,
      template: "order_confirmation",
      provider_id: data?.id ?? null,
      status: "sent",
    });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown email error";
    await admin.from("email_logs").insert({
      order_id: o.id,
      recipient: o.customer_email,
      template: "order_confirmation",
      status: "failed",
      error: msg,
    });
    return { ok: false, error: msg };
  }
}
