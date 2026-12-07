import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const styles = {
  info: { cls: "border-border bg-accent-soft text-ink", Icon: Info },
  warn: { cls: "border-transparent bg-warn-soft text-ink", Icon: AlertTriangle },
  danger: { cls: "border-transparent bg-danger-soft text-ink", Icon: XCircle },
  ok: { cls: "border-transparent bg-ok-soft text-ink", Icon: CheckCircle2 },
} as const;

export function Alert({
  variant = "info",
  title,
  children,
  className,
  role,
}: {
  variant?: keyof typeof styles;
  title?: string;
  children?: React.ReactNode;
  className?: string;
  role?: "alert" | "status";
}) {
  const { cls, Icon } = styles[variant];
  return (
    <div role={role ?? (variant === "danger" ? "alert" : "status")} className={cn("flex gap-3 rounded-md border p-3 text-sm", cls, className)}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="text-ink-muted [&_a]:text-accent [&_a]:underline">{children}</div>}
      </div>
    </div>
  );
}
