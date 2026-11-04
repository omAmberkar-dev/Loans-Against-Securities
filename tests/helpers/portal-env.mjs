/* Imported first by an in-process test of Send request: the server's config reads the portal's URL
   when it loads, and the WhatsApp phone verification relays to it (integrations/phone-verification.mjs).
   The test's fetch stub answers it; nothing leaves the machine. */
process.env.PORTAL_API_URL ||= "https://portal.test";
