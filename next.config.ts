import type { NextConfig } from "next";

const config: NextConfig = {
  assetPrefix: "/hayase",
  skipTrailingSlashRedirect: true,
  poweredByHeader: false,
  serverExternalPackages: ["exceljs"],
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};
export default config;
