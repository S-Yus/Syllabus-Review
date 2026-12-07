import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // サーバー側のみで使用するパッケージ
  serverExternalPackages: ["@prisma/client", "@prisma/adapter-pg", "pg", "ioredis", "nodemailer"],
  experimental: {
    serverActions: { bodySizeLimit: "16kb" },
  },
};

export default nextConfig;
