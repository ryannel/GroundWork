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

  it("unwraps Next.js client.tsx + layout nav bars, preserves nested JSX heading text, matches catch-all links, and records Clerk/Fumadocs widgets", async () => {
    const dir = makeTempRepo({
      "package.json": JSON.stringify({
        name: "wordloop-ui",
        dependencies: { next: "15.1.0", react: "19.0.0", "@clerk/nextjs": "6.0.0", "fumadocs-ui": "15.0.0" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } },
      }),
      "app/layout.tsx": `
        import { TopNav } from "@/components/TopNav";
        export default function RootLayout({ children }: any) {
          return <html><body><TopNav />{children}</body></html>;
        }
      `,
      "components/TopNav.tsx": `
        import Link from "next/link";
        export function TopNav() {
          return (
            <nav>
              <Link href="/meetings">Meetings</Link>
              <Link href="/docs/users/getting-started/create-account">Docs Guide</Link>
            </nav>
          );
        }
      `,
      "app/(home)/page.tsx": `
        import Link from "next/link";
        import { ArrowRight } from "lucide-react";
        export default function HomePage() {
          return (
            <main>
              <h1>
                Real-time meeting
                <br />
                intelligence —{" "}
                <span className="text-primary">built, documented</span>,
                <br />
                and ready to run.
              </h1>
              <Link href="/docs/users/getting-started/create-account">
                Get Started <ArrowRight />
              </Link>
            </main>
          );
        }
      `,
      "app/docs/[[...slug]]/page.tsx": `
        import { DocsPage, DocsBody } from "fumadocs-ui/page";
        export default function DocPage() {
          return <DocsPage><DocsBody>Hello</DocsBody></DocsPage>;
        }
      `,
      "app/(auth)/sign-in/[[...sign-in]]/page.tsx": `
        import { SignIn } from "@clerk/nextjs";
        export default function SignInPage() {
          return <SignIn />;
        }
      `,
      "app/(app)/meetings/page.tsx": `
        import MeetingsPageClient from "./client";
        import { SWRProvider } from "@/components/SWRProvider";
        export default function MeetingsPage() {
          return <SWRProvider><MeetingsPageClient /></SWRProvider>;
        }
      `,
      "components/SWRProvider.tsx": `export function SWRProvider({ children }: any) { return <>{children}</>; }`,
      "app/(app)/meetings/client.tsx": `
        "use client";
        import Link from "next/link";
        export default function MeetingsPageClient() {
          async function refresh() {
            await fetch("/api/v1/meetings");
          }
          return (
            <section>
              <StartRecordingButton onClick={refresh} />
              <Link href="/meetings/42">Open Meeting</Link>
            </section>
          );
        }
        function StartRecordingButton(_props: any) { return <button>Record</button>; }
      `,
      "app/(app)/meetings/[id]/page.tsx": `
        export default function MeetingDetailPage() {
          return <main><h1>Meeting Detail</h1></main>;
        }
      `,
    });

    const res = await scanRepository(dir);

    const home = res.screens.screens.find((s) => s.route === "/")!;
    expect(home).toBeDefined();
    expect(home.title).toBe("Real-time meeting intelligence — built, documented, and ready to run.");
    // Multi-segment catch-all link resolves to /docs/{...slug}
    expect(
      home.nav_links.some(
        (n) =>
          n.target_route === "/docs/users/getting-started/create-account" &&
          n.target_surface_id === "screen:/docs/{...slug}",
      ),
    ).toBe(true);
    // Lucide icon should not pollute blocks
    expect(home.blocks.some((b) => b.component === "ArrowRight")).toBe(false);

    const meetings = res.screens.screens.find((s) => s.route === "/meetings")!;
    expect(meetings).toBeDefined();
    // Merged from co-located ./client.tsx
    expect(meetings.blocks.some((b) => b.component === "StartRecordingButton")).toBe(true);
    expect(
      meetings.nav_links.some(
        (n) => n.target_route === "/meetings/42" && n.target_surface_id === "screen:/meetings/{id}",
      ),
    ).toBe(true);
    expect(meetings.api_calls.some((a) => a.path === "/api/v1/meetings")).toBe(true);
    // Merged from enclosing RootLayout -> TopNav
    expect(
      meetings.nav_links.some(
        (n) =>
          n.target_route === "/docs/users/getting-started/create-account" &&
          n.target_surface_id === "screen:/docs/{...slug}",
      ),
    ).toBe(true);

    const signIn = res.screens.screens.find((s) => s.route === "/sign-in/{...sign-in}")!;
    expect(signIn).toBeDefined();
    expect(signIn.blocks.some((b) => b.component === "SignIn" && b.kind === "form" && b.label === "Clerk Sign In")).toBe(true);

    const docs = res.screens.screens.find((s) => s.route === "/docs/{...slug}")!;
    expect(docs).toBeDefined();
    expect(docs.blocks.some((b) => b.component === "DocsPage" && b.label === "Fumadocs Page")).toBe(true);
  });

  it("discovers Remix / React Router v7 remix-flat-routes screens and skips api+ and layout files", async () => {
    const dir = makeTempRepo({
      "apps/remix/package.json": JSON.stringify({
        name: "@documenso/remix",
        dependencies: { "react-router": "7.1.0", "remix-flat-routes": "0.8.0", react: "18.3.0" },
      }),
      "apps/remix/react-router.config.ts": `export default { appDirectory: "app", ssr: true };`,
      "apps/remix/app/root.tsx": `export default function Root() { return <div />; }`,
      "apps/remix/app/routes/_authenticated+/_layout.tsx": `
        import { Link } from "react-router";
        export default function AuthLayout() { return <nav><Link to="/dashboard">Dashboard</Link></nav>; }
      `,
      "apps/remix/app/routes/_authenticated+/dashboard.tsx": `
        import { Link } from "react-router";
        export default function DashboardPage() {
          return <main><h1>Dashboard</h1><Link to="/admin">Admin</Link></main>;
        }
      `,
      "apps/remix/app/routes/_authenticated+/admin+/_index.tsx": `
        export default function AdminIndex() { return <main><h1>Admin Home</h1></main>; }
      `,
      "apps/remix/app/routes/_authenticated+/t.$teamUrl+/documents.$id.tsx": `
        export default function DocumentDetail() { return <main><h1>Document</h1></main>; }
      `,
      "apps/remix/app/routes/api+/stripe.webhook.ts": `
        export async function action() { return new Response("ok"); }
      `,
      "apps/remix/app/routes/_redirects+/ingest.$.tsx": `
        export async function loader() { return new Response("ok"); }
      `,
    });

    const res = await scanRepository(dir);
    const routes = res.screens.screens.map((s) => s.route);
    expect(routes).toContain("/dashboard");
    expect(routes).toContain("/admin");
    expect(routes).toContain("/t/{teamUrl}/documents/{id}");
    // Must exclude api+ resource routes, _layout files, and loader-only redirect routes
    expect(routes.some((r) => r.includes("stripe") || r.includes("layout") || r.includes("ingest"))).toBe(false);

    const dashboard = res.screens.screens.find((s) => s.route === "/dashboard")!;
    expect(dashboard.framework).toBe("react-router");
    expect(dashboard.layout_group).toBe("_authenticated");
    expect(dashboard.layout_files).toContain("apps/remix/app/routes/_authenticated+/_layout.tsx");
    expect(dashboard.nav_links.some((n) => n.target_route === "/admin" && n.target_surface_id === "screen:/admin")).toBe(true);
  });

  it("extracts Blazor .razor @page screens with UTF-8 BOM, Expo Router screens, and Phoenix LiveView screens", async () => {
    const dir = makeTempRepo({
      // Blazor with UTF-8 BOM
      "src/WebApp/WebApp.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      "src/WebApp/Components/Layout/HeaderBar.razor": `\uFEFF<header><NavLink href="/">Home</NavLink><a href="/cart">Cart</a></header>`,
      "src/WebApp/Components/Pages/Catalog.razor": `\uFEFF@page "/"\n<PageTitle>Catalog</PageTitle>\n<CatalogList />`,
      "src/WebApp/Components/Pages/ItemPage.razor": `\uFEFF@page "/item/{itemId:int}"\n<PageTitle>Item Detail</PageTitle>\n<a href="cart">View Cart</a>`,
      "src/WebApp/Components/Pages/CartPage.razor": `\uFEFF@page "/cart"\n<PageTitle>Shopping Bag</PageTitle>\n<form method="post"><button type="submit">Apply</button></form>\n<a href="checkout">Check out</a>\n@code { void Go() { Nav.NavigateTo("user/orders"); } }`,
      "src/WebApp/Components/Pages/Checkout.razor": `\uFEFF@page "/checkout"\n<h1>Checkout</h1>`,
      "src/WebApp/Components/Pages/Orders.razor": `\uFEFF@page "/user/orders"\n<h1>Orders</h1>`,
      // Expo Router
      "src/mobile/package.json": JSON.stringify({ name: "mobile", main: "expo-router/entry", dependencies: { "expo-router": "4.0.0", react: "19.0.0" } }),
      "src/mobile/app/(tabs)/_layout.tsx": `export default function TabsLayout() { return <div />; }`,
      "src/mobile/app/(tabs)/index.tsx": `export default function TabHome() { return <ProductList />; }\nfunction ProductList() { return <div />; }`,
      "src/mobile/app/(tabs)/cart.tsx": `export default function TabCart() { return <CartSummary />; }\nfunction CartSummary() { return <div />; }`,
      // Phoenix LiveView
      "src/flagd-ui/mix.exs": `defmodule FlagdUi.MixProject do end`,
      "src/flagd-ui/lib/flagd_ui_web/router.ex": `
        defmodule FlagdUiWeb.Router do
          scope "/", FlagdUiWeb do
            pipe_through :browser
            live "/", Dashboard
            live "/advanced", AdvancedEditor
          end
        end
      `,
      "src/flagd-ui/lib/flagd_ui_web/live/dashboard.ex": `
        defmodule FlagdUiWeb.Dashboard do
          alias FlagdUiWeb.Components.Navbar
          def render(assigns) do
            ~H"""
            <Navbar.navbar />
            <.form for={@flags}></.form>
            """
          end
        end
      `,
      "src/flagd-ui/lib/flagd_ui_web/live/advanced_editor.ex": `
        defmodule FlagdUiWeb.AdvancedEditor do
          def render(assigns), do: ~H"<div>Advanced</div>"
        end
      `,
      "src/flagd-ui/lib/flagd_ui_web/components/navbar.ex": `
        defmodule FlagdUiWeb.Components.Navbar do
          def navbar(assigns) do
            ~H"""
            <.link navigate={~p"/"}>Basic</.link>
            <.link navigate={~p"/advanced"}>Advanced</.link>
            """
          end
        end
      `,
    });

    const res = await scanRepository(dir);

    // Blazor checks
    const blazorScreens = res.screens.screens.filter((s) => s.package_root === "src/WebApp");
    expect(blazorScreens.map((s) => s.route)).toEqual(
      expect.arrayContaining(["/", "/item/{itemId}", "/cart", "/checkout", "/user/orders"]),
    );
    const cart = blazorScreens.find((s) => s.route === "/cart")!;
    expect(cart.title).toBe("Shopping Bag");
    expect(cart.blocks.some((b) => b.kind === "form")).toBe(true);
    expect(cart.nav_links.some((n) => n.target_route === "/checkout" && n.target_surface_id === "screen:/checkout")).toBe(true);
    expect(cart.nav_links.some((n) => n.target_route === "/user/orders" && n.via === "router_push")).toBe(true);

    // Expo Router checks
    const expoScreens = res.screens.screens.filter((s) => s.package_root === "src/mobile");
    expect(expoScreens.map((s) => s.route)).toEqual(expect.arrayContaining(["/", "/cart"]));
    expect(expoScreens.find((s) => s.route === "/")?.layout_group).toBe("(tabs)");

    // Phoenix LiveView checks
    const phoenixScreens = res.screens.screens.filter((s) => s.package_root === "src/flagd-ui");
    expect(phoenixScreens.map((s) => s.route)).toEqual(expect.arrayContaining(["/", "/advanced"]));
    const dash = phoenixScreens.find((s) => s.route === "/")!;
    expect(dash.nav_links.some((n) => n.target_route === "/advanced" && n.target_surface_id === "screen:/advanced")).toBe(true);
  });

  it("does not leak searchParams.toString or bare fetch into screen api_calls and resolves object-arg API wrappers", async () => {
    const dir = makeTempRepo({
      "package.json": JSON.stringify({ name: "shop-frontend", dependencies: { next: "14.2.0", react: "18.3.0" } }),
      "utils/Request.ts": `
        export default async function request({ url = "", method = "GET", queryParams = {} }: any) {
          const searchParams = new URLSearchParams(Object.entries(queryParams));
          const response = await fetch(\`\${url}?\${searchParams.toString()}\`, { method });
          return response.json();
        }
      `,
      "gateways/Api.gateway.ts": `
        import request from "../utils/Request";
        export async function listProducts() {
          return request({ url: "/api/products", method: "GET" });
        }
      `,
      "pages/index.tsx": `
        import { listProducts } from "../gateways/Api.gateway";
        export default function HomePage() {
          void listProducts();
          return <main><h1>Shop</h1></main>;
        }
      `,
    });

    const res = await scanRepository(dir);
    const home = res.screens.screens.find((s) => s.route === "/")!;
    expect(home).toBeDefined();
    expect(home.api_calls.some((a) => a.path === "searchParams.toString" || a.path === "fetch")).toBe(false);
    expect(home.api_calls.some((a) => a.path === "/api/products")).toBe(true);
  });
});
