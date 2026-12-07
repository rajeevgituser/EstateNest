import nodemailer, { type Transporter } from "nodemailer";

type MailMessage = { to: string; subject: string; text: string; html: string };
type MailSink = (message: MailMessage) => Promise<void>;

let transporter: Transporter | undefined;
let testSink: MailSink | undefined;

export function validateEmailConfiguration() {
  if (process.env.EMAIL_ENABLED !== "true") return;
  const required = ["EMAIL_HOST", "EMAIL_PORT", "EMAIL_USER", "EMAIL_PASSWORD", "EMAIL_FROM", "FRONTEND_URL"];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) throw new Error(`Email delivery is enabled but configuration is incomplete: ${missing.join(", ")}`);
  if (!Number.isInteger(Number(process.env.EMAIL_PORT))) throw new Error("EMAIL_PORT must be an integer.");
  try {
    new URL(process.env.FRONTEND_URL!);
  } catch {
    throw new Error("FRONTEND_URL must be a valid absolute URL when email delivery is enabled.");
  }
}

export function emailDeliveryConfigured() {
  return process.env.EMAIL_ENABLED === "true";
}

function getTransporter() {
  if (!transporter) {
    validateEmailConfiguration();
    if (!emailDeliveryConfigured()) return null;
    transporter = nodemailer.createTransport({
      host: process.env.EMAIL_HOST,
      port: Number(process.env.EMAIL_PORT),
      secure: process.env.EMAIL_SECURE === "true",
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD },
    });
  }
  return transporter;
}

export async function deliverAccountEmail(message: MailMessage) {
  if (testSink) {
    await testSink(message);
    return true;
  }
  const transport = getTransporter();
  if (!transport) return false;
  await transport.sendMail({ from: process.env.EMAIL_FROM, ...message });
  return true;
}

// The test suite uses a private in-process sink to exercise real token persistence
// without sending credentials or account links through a public mail provider.
export function setEmailTestSink(sink: MailSink | undefined) {
  testSink = sink;
}
