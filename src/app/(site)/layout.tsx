import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { SessionProvider } from "@/components/session-provider";
import { Alert } from "@/components/ui/alert";
import { isSubmissionsPaused } from "@/server/repositories/settings-repository";

// DB 状態（投稿停止）を表示するため、ビルド時の静的生成は行わない
export const dynamic = "force-dynamic";

async function MaintenanceBanner() {
  let paused = false;
  try {
    paused = await isSubmissionsPaused();
  } catch {
    paused = false;
  }
  if (!paused) return null;
  return (
    <Alert variant="warn" className="mb-4" title="レビュー投稿を一時停止しています">
      閲覧は引き続きご利用いただけます。再開までお待ちください。
    </Alert>
  );
}

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <SiteHeader />
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        <MaintenanceBanner />
        {children}
      </main>
      <SiteFooter />
    </SessionProvider>
  );
}
