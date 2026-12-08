// Read payment settings from the runtime environment.
export const PAYMENT_CONFIG = {
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
};
