import assert from "node:assert/strict";
import { mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { start } from "../server/index";

delete process.env.DATABASE_URL;
process.env.TWIGGY_DATA_DIR = "memory://";
const srv = await start(0),
  base = "http://localhost:" + srv.port;
const path =
  process.env.BROWSER_PATH ??
  [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].find(existsSync);
if (!path) throw Error("Set BROWSER_PATH to a Chromium browser executable.");
mkdirSync(".local/browser-check", { recursive: true });
process.env.TEMP = process.env.TMP = resolve(".local/browser-check");
const context = await chromium.launchPersistentContext(
  resolve(".local/browser-check/profile"),
  {
    headless: true,
    executablePath: path,
    viewport: { width: 1280, height: 900 },
  },
);
try {
  await context.clearCookies();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page.getByRole("button", { name: /turn up the heat/i }).click();
  await page.getByRole("button", { name: "Yes, place order" }).waitFor();
  assert.match(await page.locator("aside").innerText(), /1 items/);
  await page
    .getByRole("textbox", { name: "Message Genie" })
    .fill("make it two");
  await page.getByRole("button", { name: "Send ↑" }).click();
  await page.getByText(/exceeds your spending limit/i).waitFor();
  await page.getByRole("button", { name: "Review order" }).click();
  await page.getByRole("button", { name: "Yes, place order" }).click();
  await page.getByText("Order placed. I’ll show each update here.").waitFor();
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  await page.getByRole("button", { name: "Cancel order" }).click();
  await page.getByText("cancelled", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page
    .getByRole("button", { name: "Sign in", exact: false })
    .first()
    .click();
  const email = "smoke-" + Date.now() + "@example.com";
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("TwiggyTesting123");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Preferences" }).waitFor();
  await page.getByRole("button", { name: "Preferences" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page
    .getByRole("button", { name: /Sign in/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Log in" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("TwiggyTesting123");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign in" })
    .click();
  await page.getByRole("button", { name: "Preferences" }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: ".local/browser-check/mobile.png",
    fullPage: true,
  });
  const currentProfile = await (await page.request.get(base + "/api/profile")).json();
  assert.ok((await page.request.put(base + "/api/profile", {data: {...currentProfile,budget:2000}})).ok());
  const hostTurn=await page.request.post(base+"/api/chat",{data:{message:"Order a vegetarian dosa under 500"}});
  const events=(await hostTurn.text()).trim().split("\n").map(s=>JSON.parse(s));
  assert.ok(events.some(e=>e.type==="preview"));
  if(process.env.GOOGLE_GENERATIVE_AI_API_KEY)
    assert.ok(events.some(e=>e.type==="usage"&&e.provider==="gemini"),"Group cart must start with a live Gemini plan");
  await page.getByRole("button",{name:"Invite friends"}).click();
  const inviteUrl = await page.getByLabel("Share this group link").inputValue();
  const guest = await context.browser()!.newContext();
  try {
    const friend = await guest.newPage();
    await friend.goto(inviteUrl);
    await friend.getByRole("button",{name:"View eligible dishes"}).click();
    await friend.getByRole("button",{name:/₹.*＋/}).first().click();
    await friend.getByRole("alert").getByText(/added to the group cart/).waitFor();
    await page.locator(".asidehead").getByText("2 items").waitFor();
    await page.getByRole("button",{name:"Close link"}).click();
    await friend.reload();
    await friend.getByRole("button",{name:"View eligible dishes"}).click();
    await friend.getByRole("alert").getByText(/expired or was closed/).waitFor();
  } finally { await guest.close(); }
  assert.deepEqual(errors, []);
  console.log(
    "Browser passed: guest ordering, budget, preview, checkout, cancellation, signup, login, mobile layout.",
  );
} finally {
  await context.close();
  await srv.close();
}
