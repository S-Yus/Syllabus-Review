import { Alert } from "@/components/ui/alert";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Alert variant="warn" title="草案">
        本ページは公開前の草案です。正式公開前に運営者による確認と、必要に応じて専門家による法的確認を受けてください。
      </Alert>
      <article className="legal">{children}</article>
    </div>
  );
}
