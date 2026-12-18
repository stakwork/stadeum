"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { AccountMenu, type Person } from "./account-menu";
import { CallRailCard, useCall } from "./call";
import { LogoMark } from "./logo-mark";
import { SETTINGS, settingsPage, type SettingsItem } from "./settings-nav";

export interface RailProps {
  orgName: string;
  /** The org's logo (an image URL), or null for the stadeum mark. */
  logo: string | null;
  /** The top item, `/`: the assistant's title, or "Home" without one. */
  home: string;
  /** Strut's other apps in the rail, in launcher order: every one but those an admin unpinned (an admin-only one in an admin's rail alone). */
  apps: Array<{ title: string; href: string }>;
  admin: boolean;
  person: Person;
}

/**
 * The left rail. Working, it holds the home (the assistant), Calls, the
 * apps and the person's menu; on a Settings page it holds Settings' own
 * pages and a way back. A call that is on shows at the bottom, on every
 * page but Calls (on phones, in the top bar), so it is in reach anywhere.
 * On phones the rail folds behind a menu button and, when opened, sits
 * above the page in the flow: it pushes content down, never covers it.
 */
export function Rail({ orgName, logo, home, apps, admin, person }: RailProps) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);

  const current = settingsPage(path);
  const call = useCall();
  const showCall = call.active && path !== "/calls";

  return (
    <>
      <div className="flex items-center justify-between border-b border-rule px-4 py-3 md:hidden">
        <Wordmark orgName={orgName} logo={logo} small />
        {showCall && (
          <span className="mr-2 ml-auto">
            <CallRailCard compact />
          </span>
        )}
        <button
          type="button"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="rail"
          onClick={() => setOpen((o) => !o)}
          className="grid size-11 place-items-center rounded-[10px] border border-rule-strong bg-surface text-ink active:scale-[0.97]"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden
          >
            {open ? <path d="M4.5 4.5l9 9M13.5 4.5l-9 9" /> : <path d="M3 5h12M3 9h12M3 13h12" />}
          </svg>
        </button>
      </div>

      <nav
        id="rail"
        aria-label={current ? "Settings" : "Main"}
        className={`${open ? "flex" : "hidden"} flex-col gap-6 border-b border-rule px-5 py-6 md:sticky md:top-0 md:flex md:h-dvh md:w-[232px] md:shrink-0 md:gap-0 md:border-r md:border-b-0 md:pt-7 md:pb-4`}
      >
        {current ? (
          <>
            <div className="flex flex-col gap-6 md:-mx-5 md:min-h-0 md:flex-1 md:overflow-y-auto md:px-5 md:pb-3">
              <Link
                href="/"
                className="flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-[14px] text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M10 3.5L5.5 8l4.5 4.5" />
                </svg>
                Back to {orgName}
              </Link>
              <SettingsSection label="You" items={SETTINGS.you} current={current} />
              {admin && (
                <SettingsSection
                  label="Organisation"
                  items={SETTINGS.organisation}
                  current={current}
                />
              )}
            </div>
            {showCall && (
              <div className="hidden shrink-0 pt-2.5 md:block">
                <CallRailCard />
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-col gap-6 md:min-h-0 md:flex-1">
              <div className="hidden shrink-0 px-3 md:block">
                <Wordmark orgName={orgName} logo={logo} />
              </div>

              <div className="flex shrink-0 flex-col gap-0.5">
                <Item href="/" active={path === "/"} strong>
                  {home}
                </Item>
                <Item href="/calls" active={path === "/calls"}>
                  Calls
                </Item>
              </div>

              {apps.length > 0 && (
                <Section label="Apps" href={admin ? "/apps" : undefined} className="md:min-h-0 md:flex-1">
                  <div className="flex flex-col gap-0.5 md:-mx-5 md:min-h-0 md:flex-1 md:overflow-y-auto md:px-5 md:pb-3">
                    {apps.map((a) => (
                      <Item key={a.href} href={a.href} active={path === a.href}>
                        {a.title}
                      </Item>
                    ))}
                  </div>
                </Section>
              )}
            </div>

            <div className="relative z-10 flex shrink-0 flex-col gap-2.5">
              {showCall && (
                <div className="hidden md:block">
                  <CallRailCard />
                </div>
              )}
              <div className="border-t border-rule pt-2.5">
                <AccountMenu person={person} admin={admin} />
              </div>
            </div>
          </>
        )}
      </nav>
    </>
  );
}

function SettingsSection({
  label,
  items,
  current,
}: {
  label: string;
  items: SettingsItem[];
  current: string;
}) {
  return (
    <Section label={label}>
      {items.map((i) => (
        <Item key={i.pages[0]!.href} href={i.pages[0]!.href} active={i.pages.some((p) => p.href === current)}>
          {i.label}
        </Item>
      ))}
    </Section>
  );
}

function Wordmark({ orgName, logo, small }: { orgName: string; logo: string | null; small?: boolean }) {
  return (
    <Link href="/" className="flex flex-col gap-0.5 text-ink">
      <span className="flex items-center gap-2">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" className={`${small ? "size-[22px]" : "size-6"} object-contain`} />
        ) : (
          <LogoMark size={small ? 22 : 24} />
        )}
        <span className={`font-serif leading-none tracking-[-0.02em] ${small ? "text-[22px]" : "text-[24px]"}`}>
          stadeum
        </span>
      </span>
      <span className={`${small ? "text-[12px]" : "text-[13px]"} text-ink-3`}>{orgName}</span>
    </Link>
  );
}

function Section({
  label,
  href,
  className,
  children,
}: {
  label: string;
  href?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const heading = "shrink-0 px-3 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase";
  return (
    <div className={`flex flex-col gap-0.5 ${className ?? ""}`}>
      {href ? (
        <Link
          href={href}
          className={`${heading} self-start underline decoration-rule-strong underline-offset-4 transition-colors duration-150 hover:text-ink hover:decoration-ink-3`}
        >
          {label}
        </Link>
      ) : (
        <span className={heading}>{label}</span>
      )}
      {children}
    </div>
  );
}

function Item({
  href,
  active,
  strong,
  children,
}: {
  href: string;
  active: boolean;
  strong?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      title={typeof children === "string" ? children : undefined}
      className={`flex min-w-0 shrink-0 items-center rounded-lg px-3 text-[15px] transition-colors duration-150 ${strong ? "h-10" : "h-9"} ${
        active ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"
      }`}
    >
      <span className="min-w-0 truncate">{children}</span>
    </Link>
  );
}
