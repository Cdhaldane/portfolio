// Sending account email through the site's SMTP relay (the one the contact
// form and bill reminders use). NOT an endpoint itself.
//
// Really sends only on the live site, or where EMAIL_MODE=send says so.
// Anywhere else it writes the message to the console, so a local run or a test
// can never email a real person by accident.
const nodemailer = require("nodemailer");

const mailMode = () =>
  process.env.EMAIL_MODE || (process.env.VERCEL_ENV === "production" ? "send" : "log");

let transport;
function getTransport() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 8000,
      socketTimeout: 10000,
    });
  }
  return transport;
}

/** @returns {Promise<{ sent: boolean, reason?: string }>} never throws */
async function sendMail({ to, subject, text }) {
  if (mailMode() !== "send") {
    console.log(`[mail not sent, EMAIL_MODE=${mailMode()}] ${subject}\n${text}`);
    return { sent: false, reason: "log" };
  }
  if (!process.env.SMTP_HOST || !process.env.CONTACT_FROM) {
    console.error("[mail] not sent: SMTP isn't configured");
    return { sent: false, reason: "unconfigured" };
  }
  try {
    await getTransport().sendMail({ from: process.env.CONTACT_FROM, to, subject, text });
    return { sent: true };
  } catch (err) {
    // No recipient in the log: addresses stay in the database.
    console.error("[mail] send failed:", err.code || "", err.responseCode || "");
    return { sent: false, reason: "failed" };
  }
}

module.exports = { mailMode, sendMail };
