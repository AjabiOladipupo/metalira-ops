import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Same-page section links. Absolute so they work from the role pages too. */
export const SECTION_LINKS = [
  { href: "/#product", label: "Product" },
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#lira", label: "Lira" },
  { href: "/#pilot", label: "Pilot" },
] as const;

/** Header text link (prototype `.navl`). */
export const navLinkClass =
  "text-[15px] font-medium text-foreground no-underline transition-colors hover:text-signal";

/** The 1200px column every marketing block sits in, with the 16/24px gutters. */
export function Container({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full max-w-[1200px] px-4 lg:px-6", className)}>{children}</div>
  );
}

/** Large link button (48px), primary or outline. */
export function CtaLink({
  href,
  variant = "primary",
  className,
  children,
}: {
  href: string;
  variant?: "primary" | "outline";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        buttonVariants({ variant: variant === "primary" ? "default" : "outline" }),
        "h-12 px-[22px] text-[15px] font-semibold no-underline",
        variant === "outline" && "border-foreground",
        className,
      )}
    >
      {children}
    </Link>
  );
}

