import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // "build:hub" makes plain files in out/, which yyfs-hub serves.
  output: process.env.YYFS_HUB ? "export" : undefined,
  // Lets phones on the local network load the dev server's scripts.
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "*.local"],
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
