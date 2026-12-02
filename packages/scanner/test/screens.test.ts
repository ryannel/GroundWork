import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "../src/scan-repo.js";

const tmpDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-screens-"));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@groundwork.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("buildScreenBlueprints", () => {
  it("extracts layout groups, breadcrumbs, tabs, overlays, nav links via barrel hooks, and API calls", async () => {
    const dir = makeTempRepo({
      "package.json": JSON.stringify({ name: "demo-ui", dependencies: { next: "14.2.0", react: "18.3.0" } }),
      "src/app/layout.tsx": `export default function RootLayout({ children }: any) { return <html><body>{children}</body></html>; }`,
      "src/app/(common)/layout.tsx": `export default function CommonLayout({ children }: any) { return <div>{children}</div>; }`,
      "src/app/(common)/offers/[marketId]/hooks/index.ts": `export { useOffersState } from "./useOffersState";`,
      "src/app/(common)/offers/[marketId]/hooks/useOffersState.ts": `
        import { useNavigation } from "@hooks/useNavigation";
        export function useOffersState() {
          const { push } = useNavigation();
          async function loadOffers(marketId: string) {
            return fetch("/api/offers");
          }
          function gotoDetail(marketId: string, id: string) {
            push(\`/offers/\${marketId}/\${id}\`);
          }
          return { loadOffers, gotoDetail };
        }
      `,
      "src/app/(common)/offers/[marketId]/page.tsx": `
        'use client';
        import dynamic from "next/dynamic";
        import { useOffersState } from "./hooks";
        import { CarsTable } from "./components/CarsTable";
        const OfferFormDrawer = dynamic(() => import("./components/OfferFormDrawer"), { ssr: false });
        export default function OffersPage() {
          const actions = useOffersState();
          const tab = "cars";
          return (
            <PageStructure breadcrumbs={["Dashboard", "Offers"]} title="Market Offers">
              <Tabs tabs={[{ label: "Cars", value: "cars" }, { label: "Add-ons", value: "addons" }]} />
              {tab === "cars" && <CarsTable onSelect={actions.gotoDetail} />}
              <Button onClick={actions.gotoDetail}>Create Offer</Button>
              <OfferFormDrawer />
            </PageStructure>
          );
        }
      `,
      "src/app/(common)/offers/[marketId]/components/CarsTable.tsx": `export function CarsTable() { return <table />; }`,
      "src/app/(common)/offers/[marketId]/components/OfferFormDrawer.tsx": `export default function OfferFormDrawer() { return <form />; }`,
      "src/app/(common)/offers/[marketId]/[offerId]/page.tsx": `
        import { redirect } from "next/navigation";
        export default function OfferDetailPage() {
          if (false) redirect("/offers/se");
          return <main><h1>Offer Detail</h1></main>;
        }
      `,
    });

    const res = await scanRepository(dir);
    expect(res.screens.screens.length).toBe(2);

    const offers = res.screens.screens.find((s) => s.route === "/offers/{marketId}")!;
    expect(offers).toBeDefined();
    expect(offers.framework).toBe("nextjs-app");
    expect(offers.rendering).toBe("client");
    expect(offers.layout_group).toBe("(common)");
    expect(offers.layout_files).toEqual(["src/app/(common)/layout.tsx", "src/app/layout.tsx"]);
    expect(offers.title).toBe("Market Offers");
    expect(offers.breadcrumbs).toEqual(["Dashboard", "Offers"]);
    expect(offers.tabs).toEqual([
      { label: "Cars", value: "cars" },
      { label: "Add-ons", value: "addons" },
    ]);

    const drawer = offers.blocks.find((b) => b.component === "OfferFormDrawer");
    expect(drawer?.kind).toBe("drawer");
    expect(drawer?.overlay).toBe(true);

    const table = offers.blocks.find((b) => b.component === "CarsTable");
    expect(table?.kind).toBe("table");
    expect(table?.conditional).toContain("tab");

    expect(offers.nav_links.some((n) => n.target_surface_id === "screen:/offers/{marketId}/{offerId}" && n.via === "router_push")).toBe(true);
    expect(offers.api_calls.some((a) => a.path === "/api/offers")).toBe(true);

    const detail = res.screens.screens.find((s) => s.route === "/offers/{marketId}/{offerId}")!;
    expect(detail.rendering).toBe("server");
    expect(detail.title).toBe("Offer Detail");
    expect(detail.nav_links.some((n) => n.target_surface_id === "screen:/offers/{marketId}" && n.via === "redirect")).toBe(true);
  });
});
