import type { Metadata } from "next";
import { SettingsPanel } from "@/features/auth/settings-panel";

export const metadata: Metadata = { title: "設定・プライバシー" };

export default function SettingsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">設定・プライバシー</h1>
      <SettingsPanel />
    </div>
  );
}
