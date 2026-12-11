import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import nodemailer from "npm:nodemailer@6.9.16";

const SMTP_HOST = "smtp.gmail.com";
const SMTP_PORT = 587;
const DEFAULT_SMTP_USER = "devops@brandmirchi.com";
const DEFAULT_TO = ["aditya@brandmirchi.com"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const to = Array.isArray(body.to) && body.to.length ? body.to.map(String) : DEFAULT_TO;
    const subject = String(body.subject || "Smart Analytics notice");
    const html = String(body.html || "");
    const text = String(body.text || "");
    if (!html && !text) {
      return new Response(JSON.stringify({ ok: false, error: "html or text required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const pass = (Deno.env.get("SMTP_PASS") ?? "").replace(/\s+/g, "").trim();
    if (!pass) throw new Error("Missing SMTP_PASS Edge secret");
    const user = Deno.env.get("SMTP_USER")?.trim() || DEFAULT_SMTP_USER;

    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: false,
      auth: { user, pass },
    });
    const info = await transporter.sendMail({
      from: `Smart Analytics <${user}>`,
      to: to.join(", "),
      subject,
      html: html || undefined,
      text: text || undefined,
    });

    return new Response(
      JSON.stringify({
        ok: true,
        kind: body.kind || null,
        messageId: info.messageId ?? null,
        to,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
