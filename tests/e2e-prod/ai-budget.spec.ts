import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

Object.assign(process.env, Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])));
const { asOwner, closeClients, createAuthUser, resetWithConfirmedFixture, testClients } = await import("../helpers/owner");
const { resetAiBudgetFixture } = await import("../helpers/ai-budget");
const { updateSettings } = await import("@/server/application/settings");
const { listMonthlyCycles, resolveOccurrence } = await import("@/server/application/monthly");
const { addDays, businessDateOf } = await import("@/lib/business-time");
const clients = testClients();
let user: Awaited<ReturnType<typeof createAuthUser>>;

test.beforeAll(async () => {
  user = await createAuthUser(clients.authAdmin, "e2e-prod-ai-budget");
});
test.beforeEach(async () => {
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
  await expect(suggestion).toContainText("300.000");
  await expect.poll(() => prefetched.filter((path) => path === "/rutinitas").length).toBeGreaterThan(0);
  await page.goto("/pengaturan");
  await page.getByLabel("Budget AI per bulan di BCA", { exact: true }).fill("800.000");
  await page.getByRole("button", { name: "Simpan budget AI", exact: true }).click();
  await expect(page.getByText("Tersimpan.", { exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Navigasi utama" });
  await nav.getByRole("link", { name: "Rutinitas", exact: true }).click();
  await expect(suggestion).toContainText("100.000");
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(suggestion).toContainText("100.000");
  await card.getByRole("link", { name: "Catat transfer", exact: true }).click();
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("100.000");
  await nav.getByRole("link", { name: "Rutinitas", exact: true }).click();
  const charge = page.locator("li").filter({ has: page.getByText("AI berikutnya", { exact: true }) }).last();
  await charge.getByRole("button", { name: /^Konfirmasi sesuai saran/ }).click();
  await expect(charge.getByText("Dikonfirmasi", { exact: true })).toBeVisible();
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(card.locator("dl > div").filter({ has: page.getByText("Sudah dibayar untuk AI", { exact: true }) })).toContainText("300.000");
  await expect(card.locator("dl > div").filter({ has: page.getByText("Sisa budget bulan ini", { exact: true }) })).toContainText("500.000");
  await expect(card.locator("dl > div").filter({ has: page.getByText("Cadangan AI bulan ini", { exact: true }) })).toContainText("Rp0");
  await expect(card.locator("dl > div").filter({ has: page.getByText("Total dana AI yang ditahan", { exact: true }) })).toContainText("800.000");
  await expect(suggestion).toContainText("600.000");
});

test("existing BCA cash reserves this month's AI budget before income is received on home, routines and the transfer form", async ({ page }) => {
  const now = new Date();
  const today = businessDateOf(now);
  const current = today.slice(0, 7);
  const previousEnd = addDays(`${current}-01`, -1);
  const owner = await resetWithConfirmedFixture(clients, user.id, `${previousEnd}T20:00:00+07:00`, (draft) => {
    // Existing personal cash 1,504,147 plus external 431,999.93; no income to invent.
    draft.accounts[1].physicalBalance = "1936146.93";
  });
  await asOwner(clients.runtime, user.id, async (tx, p) => {
    const cycle = (await listMonthlyCycles(tx, p.ownerId, now)).find((c) => c.cycleKey === current)!;
    await resolveOccurrence(tx, p.ownerId, "RECURRING_EXPENSE", cycle.obligations.find((o) => o.kind === "BANK_FEE")!.occurrenceId, { outcome: "NOT_CHARGED" }, now);
    await updateSettings(tx, p.ownerId, { aiBudget: { accountId: owner.accountIds.monthly, amount: "700000" } }, now);
  });
  const atMonthEnd = addDays(today, 1).slice(0, 7) !== current;
  const expectedSuggestion = atMonthEnd ? "104.147" : "804.147";
  const expectedHeld = atMonthEnd ? "1.400.000" : "700.000";
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Budget AI · BCA", exact: true }) }).last();
  const row = (label: string) => card.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
  await expect(row("Cadangan AI bulan ini")).toContainText("700.000");
  await expect(row("Total dana AI yang ditahan")).toContainText(expectedHeld);
  await expect(row("Saran transfer ke tabungan")).toContainText(expectedSuggestion);
  await expect(card.getByText("Menunggu income", { exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Rutinitas", exact: true }).click();
  await expect(row("Saran transfer ke tabungan")).toContainText(expectedSuggestion);
  await card.getByRole("link", { name: "Catat transfer", exact: true }).click();
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue(expectedSuggestion);
  await expect(row("Total dana AI yang ditahan")).toContainText(expectedHeld);
  const [counts] = await clients.admin`select
    (select count(*)::int from fintrack.ledger_entry) as events,
    (select count(*)::int from fintrack.occurrence_resolution where occurrence_type='MONTHLY_INCOME') as income_confirmations`;
  expect(counts).toEqual({ events: 0, income_confirmations: 0 });
});
