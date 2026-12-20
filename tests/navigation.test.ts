import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ULTRON_NAV_ITEMS, isNavItemActive } from "@/lib/navigation";

test("Global navigation exposes all primary ULTRON modules", () => {
  const hrefs = ULTRON_NAV_ITEMS.map((item) => item.href);
  assert.deepEqual(hrefs, ["/", "/comms", "/memory", "/hub", "/studio"]);
});

test("Active navigation detection handles exact, nested, and home routes", () => {
  assert.equal(isNavItemActive("/", "/"), true);
  assert.equal(isNavItemActive("/studio", "/"), false);
  assert.equal(isNavItemActive("/comms", "/comms"), true);
  assert.equal(isNavItemActive("/studio/review", "/studio"), true);
  assert.equal(isNavItemActive("/hub", "/studio"), false);
});

test("All primary App Router pages include UltronNav and responsive mobile drawer", async () => {
  const root = process.cwd();
  const pages = [
    "app/page.tsx",
    "app/comms/page.tsx",
    "app/memory/page.tsx",
    "app/hub/page.tsx",
    "app/studio/page.tsx",
  ];
  for (const rel of pages) {
    const src = await fs.readFile(path.join(root, rel), "utf8");
    assert.match(src, /<UltronNav\b/, `${rel} must render UltronNav`);
  }

  const navSrc = await fs.readFile(
    path.join(root, "components/UltronNav.tsx"),
    "utf8"
  );
  assert.match(navSrc, /ultron-mobile-nav/);
  assert.match(navSrc, /aria-current=/);
  assert.match(navSrc, /ULTRON_NAV_ITEMS/);
  assert.match(navSrc, /U\.L\.T\.R\.O\.N/);
  assert.match(navSrc, /STARK PROTOCOL \/\/ PEACEKEEPER AI/);
  assert.doesNotMatch(navSrc, /SYBSc CS/);

  const swSrc = await fs.readFile(path.join(root, "public/sw.js"), "utf8");
  assert.match(swSrc, /_rsc/);
  assert.match(swSrc, /\/studio/);
  assert.match(swSrc, /\/comms/);
});
