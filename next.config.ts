import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // サーバー側のみで使用するパッケージ
  // 証明の検証（snarkjs）は worker_threads・WebAssembly を使うためバンドルしない
  serverExternalPackages: ["@prisma/client", "@prisma/adapter-pg", "pg", "ioredis", "nodemailer", "@semaphore-protocol/proof", "@semaphore-protocol/group", "snarkjs", "ffjavascript"],
  // 証明鍵（公開データ。SHA-256 を端末で照合する）。ファイル名にハッシュを含まないため長期キャッシュはしない
  async headers() {
    return [
      {
        source: "/zk/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
        ],
      },
    ];
  },
  experimental: {
    serverActions: { bodySizeLimit: "16kb" },
  },
};

export default nextConfig;
