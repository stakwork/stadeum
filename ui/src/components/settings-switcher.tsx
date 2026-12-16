"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { settingsItem, settingsPage } from "./settings-nav";

const TAB = "-mb-px border-b-2 pb-2.5 text-[14px] transition-colors duration-150";
const IDLE = "border-transparent text-ink-2 hover:text-ink";

/** On a Settings page whose rail item holds several, the pages side by side. Nothing elsewhere. */
export function SettingsSwitcher() {
  // Null outside the app router, as in a rendered test.
  const current = settingsPage(usePathname() ?? "");
  const item = settingsItem(current);
  if (!item || item.pages.length < 2) return null;
  return (
    <nav aria-label={item.label} className="flex gap-5 border-b border-rule">
      {item.pages.map((p) =>
        // A plain link: next/link would prefetch it, and it is not one of stadeum's pages.
        p.newTab ? (
          <a key={p.href} href={p.href} target="_blank" rel="noopener" className={`${TAB} ${IDLE}`}>
            {p.label}
            <span aria-hidden="true" className="ml-1">
              ↗
            </span>
          </a>
        ) : (
          <Link
            key={p.href}
            href={p.href}
            aria-current={p.href === current ? "page" : undefined}
            className={`${TAB} ${p.href === current ? "border-ink font-medium text-ink" : IDLE}`}
          >
            {p.label}
          </Link>
        ),
      )}
    </nav>
  );
}
