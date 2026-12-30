export interface UltronNavItem {
  href: "/" | "/call" | "/comms" | "/memory" | "/hub" | "/studio";
  label: string;
  shortLabel: string;
  description: string;
}

export const ULTRON_NAV_ITEMS: readonly UltronNavItem[] = [
  {
    href: "/",
    label: "Core",
    shortLabel: "Core",
    description: "Voice & AI Assistant",
  },
  {
    href: "/call",
    label: "VoIP Call",
    shortLabel: "Call",
    description: "Two-Way Audio Calling",
  },
  {
    href: "/comms",
    label: "Comms",
    shortLabel: "Comms",
    description: "Messages & Calls",
  },
  {
    href: "/memory",
    label: "Memory",
    shortLabel: "Memory",
    description: "Persistent Vault",
  },
  {
    href: "/hub",
    label: "Google Hub",
    shortLabel: "Hub",
    description: "Calendar, Gmail & YouTube",
  },
  {
    href: "/studio",
    label: "YouTube Studio",
    shortLabel: "Studio",
    description: "Intelligence, Strategy & Production",
  },
] as const;

export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}
