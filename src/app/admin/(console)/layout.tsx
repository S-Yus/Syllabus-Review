import type { Metadata } from "next";
import { AdminShell } from "@/features/admin/admin-shell";
import { requireAdminPage } from "@/server/page-auth";

export const metadata: Metadata = { title: "管理コンソール" };
export const dynamic = "force-dynamic";

export default async function AdminConsoleLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdminPage();
  return <AdminShell displayName={admin.displayName}>{children}</AdminShell>;
}
