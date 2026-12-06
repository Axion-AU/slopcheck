import { defineConfig, defineWorker, bindings, triggers } from "cf/config";

export default defineConfig(({ mode }) => {
  const sharedVars = {
    ANALYSIS_MODE: bindings.text("async"),
    OPS_EMAIL: bindings.text("mail@finneh.xyz"),
  };

  if (mode === "sandbox") {
    return {
      worker: defineWorker({
        name: "slopcheck-sandbox",
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        entrypoint: "./src/worker.js",
        observability: { enabled: true },
        assets: {
          notFoundHandling: "single-page-application",
          runWorkerFirst: [
            "/webhook/*",
            "/report/*",
            "/internal/*",
            "/health",
            "/api/*",
            "/teardowns",
            "/teardowns/*",
            "/care",
            "/care/*",
            "/check",
            "/check/*",
            "/ai-code-review",
            "/ai-code-review/*",
            "/technical-due-diligence",
            "/technical-due-diligence/*",
            "/vibe-coding-risks",
            "/vibe-coding-risks/*",
            "/nextjs-code-review",
            "/nextjs-code-review/*",
            "/lovable-app-review",
            "/lovable-app-review/*",
            "/bolt-app-review",
            "/bolt-app-review/*",
          ],
        },
        triggers: [triggers.scheduled({ schedule: "* * * * *" })],
        env: {
          ...sharedVars,
          ASSETS: bindings.assets(),
          REPORT_BUCKET: bindings.r2({ name: "slopcheck-reports-sandbox" }),
          PUBLIC_BASE_URL: bindings.text("https://slopcheck-sandbox.finneh.workers.dev"),
          DELIVERY_DELAY_MIN_SECONDS: bindings.text("20"),
          DELIVERY_DELAY_MAX_SECONDS: bindings.text("40"),
          CHECKOUT_LIVEMODE: bindings.text("false"),
          SLOPCHECK_PAYMENT_LINK_ID: bindings.text("plink_1UjcCR2WeqmTkf7MfJaP6au8"),
        },
      }),
    };
  }

  if (mode === "hooks") {
    return {
      worker: defineWorker({
        name: "slopcheck-hooks",
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        entrypoint: "./src/worker.js",
        observability: { enabled: true },
        triggers: [triggers.scheduled({ schedule: "* * * * *" })],
        env: {
          ...sharedVars,
          REPORT_BUCKET: bindings.r2({ name: "slopcheck-reports" }),
          PUBLIC_BASE_URL: bindings.text("https://slopcheck-hooks.finneh.workers.dev"),
          DELIVERY_DELAY_MIN_MINUTES: bindings.text("30"),
          DELIVERY_DELAY_MAX_MINUTES: bindings.text("90"),
          CHECKOUT_LIVEMODE: bindings.text("true"),
          SLOPCHECK_PAYMENT_LINK_ID: bindings.text("plink_1UjBewFT12KWgNTDGCfmmIBQ"),
        },
      }),
    };
  }

  return {
    worker: defineWorker({
      name: "slopcheck",
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "./src/worker.js",
      observability: { enabled: true },
      domains: ["slopcheck.axionventures.com.au"],
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: [
          "/webhook/*",
          "/report/*",
          "/internal/*",
          "/health",
          "/api/*",
          "/teardowns",
          "/teardowns/*",
          "/care",
          "/care/*",
          "/check",
          "/check/*",
          "/ai-code-review",
          "/ai-code-review/*",
          "/technical-due-diligence",
          "/technical-due-diligence/*",
          "/vibe-coding-risks",
          "/vibe-coding-risks/*",
          "/nextjs-code-review",
          "/nextjs-code-review/*",
          "/lovable-app-review",
          "/lovable-app-review/*",
          "/bolt-app-review",
          "/bolt-app-review/*",
        ],
      },
      triggers: [triggers.scheduled({ schedule: "* * * * *" })],
      env: {
        ...sharedVars,
        ASSETS: bindings.assets(),
        REPORT_BUCKET: bindings.r2({ name: "slopcheck-reports" }),
        PUBLIC_BASE_URL: bindings.text("https://slopcheck.axionventures.com.au"),
        DELIVERY_DELAY_MIN_MINUTES: bindings.text("30"),
        DELIVERY_DELAY_MAX_MINUTES: bindings.text("90"),
        CHECKOUT_LIVEMODE: bindings.text("true"),
        SLOPCHECK_PAYMENT_LINK_ID: bindings.text("plink_1UjBewFT12KWgNTDGCfmmIBQ"),
      },
    }),
  };
});
