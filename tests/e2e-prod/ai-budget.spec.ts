import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

Object.assign(process.env, Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])));
const { asOwner, closeClients, createAuthUser, testClients } = await import("../helpers/owner");
const { resetAiBudgetFixture } = await import("../helpers/ai-budget");
const { updateSettings } = await import("@/server/application/settings");
const clients = testClients();
let user: Awaited<ReturnType<typeof createAuthUser>>;

test.beforeAll(async () => {
  user = await createAuthUser(clients.authAdmin, "e2e-prod-ai-budget");
  const { owner } = await resetAiBudgetFixture(clients, user.id);
  await asOwner(clients.runtime, user.id, (tx, p) => updateSettings(tx, p.ownerId, { aiBudget: { accountId: owner.accountIds.monthly, amount: "700000" } }));
});
test.afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

test("saving a new budget refreshes advice on prefetched home and routine tabs", async ({ page }) => {
  const prefetched: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("_rsc")) prefetched.push(new URL(request.url()).pathname);
  });
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Budget AI · BCA", exact: true }) }).last();
  const suggestion = card.locator("dl > div").filter({ has: page.getByText("Saran transfer ke tabungan", { exact: true }) });
  await expect(suggestion).toContainText("1.000.000");
  await expect.poll(() => prefetched.filter((path) => path === "/rutinitas").length).toBeGreaterThan(0);
  await page.goto("/pengaturan");
  await page.getByLabel("Budget AI per bulan di BCA", { exact: true }).fill("800.000");
  await page.getByRole("button", { name: "Simpan budget AI", exact: true }).click();
  await expect(page.getByText("Tersimpan.", { exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Navigasi utama" });
  await nav.getByRole("link", { name: "Rutinitas", exact: true }).click();
  await expect(suggestion).toContainText("900.000");
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(suggestion).toContainText("900.000");
  await card.getByRole("link", { name: "Catat transfer", exact: true }).click();
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("900.000");
  await nav.getByRole("link", { name: "Rutinitas", exact: true }).click();
  const charge = page.locator("li").filter({ has: page.getByText("AI berikutnya", { exact: true }) }).last();
  await charge.getByRole("button", { name: /^Konfirmasi sesuai saran/ }).click();
  await expect(charge.getByText("Dikonfirmasi", { exact: true })).toBeVisible();
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(card.locator("dl > div").filter({ has: page.getByText("Sudah dibayar untuk AI", { exact: true }) })).toContainText("300.000");
  await expect(card.locator("dl > div").filter({ has: page.getByText("Total dana AI yang ditahan", { exact: true }) })).toContainText("500.000");
  await expect(suggestion).toContainText("900.000");
});
