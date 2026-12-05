import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

Object.assign(process.env, Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])));
const { asOwner, closeClients, createAuthUser, testClients } = await import("../helpers/owner");
const { resetAiBudgetFixture } = await import("../helpers/ai-budget");
const { accountBalances } = await import("@/server/application/ledger");
const { recordOtherEvent } = await import("@/server/application/events");
const { updateSettings } = await import("@/server/application/settings");
const { recordTransfer } = await import("@/server/application/transfers");
const { businessDateOf } = await import("@/lib/business-time");
const clients = testClients();
let user: Awaited<ReturnType<typeof createAuthUser>>;
let fixture: Awaited<ReturnType<typeof resetAiBudgetFixture>>;

test.beforeAll(async () => { user = await createAuthUser(clients.authAdmin, "e2e-ai-budget"); });
test.beforeEach(async () => { fixture = await resetAiBudgetFixture(clients, user.id); });
test.afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await expect(page.getByText("Personal cash tercatat", { exact: true })).toBeVisible();
}

const budgetCard = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Budget AI · BCA", exact: true }) }).last();
async function expectBudget(page: Page, label: string, amount: string) {
  await expect(budgetCard(page).locator("dl > div").filter({ has: page.getByText(label, { exact: true }) })).toContainText(amount);
}

test("activation changes advice across pages without changing any financial data, and ignores the old target cap", async ({ page }) => {
  const before = await asOwner(clients.runtime, user.id, (tx, p) => accountBalances(tx, p.ownerId));
  await signIn(page);
  await page.goto("/pengaturan");
  await page.getByLabel("Budget AI per bulan di BCA", { exact: true }).fill("700.000");
  await page.getByRole("button", { name: "Aktifkan budget AI bulanan", exact: true }).click();
  await expect(page.getByRole("button", { name: "Simpan budget AI", exact: true })).toBeVisible();
  expect(await asOwner(clients.runtime, user.id, (tx, p) => accountBalances(tx, p.ownerId))).toEqual(before);
  await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Beranda", exact: true }).click();
  await expectBudget(page, "Total dana AI yang ditahan", "1.200.000");
  await expectBudget(page, "Saran transfer ke tabungan", "300.000");
  await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Rutinitas", exact: true }).click();
  await expectBudget(page, "Saran transfer ke tabungan", "300.000");
  await expect(page.getByText("Tidak ada transfer yang menunggu", { exact: true })).toHaveCount(0);
  await budgetCard(page).getByRole("link", { name: "Catat transfer", exact: true }).click();
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("300.000");
  // Existing bookmarks to a frozen 522,307 target also use the same latest advice.
  await page.goto(`/catat/transfer?target=${fixture.oldTargetId}`);
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("300.000");
});

test("recording the recommended transfer preserves the held budget and external money", async ({ page }) => {
  await asOwner(clients.runtime, user.id, (tx, p) => updateSettings(tx, p.ownerId, { aiBudget: { accountId: fixture.owner.accountIds.monthly, amount: "700000" } }));
  await signIn(page);
  await budgetCard(page).getByRole("link", { name: "Catat transfer", exact: true }).click();
  await page.getByRole("button", { name: "Simpan transfer", exact: true }).click();
  await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Beranda", exact: true }).click();
  await expectBudget(page, "Total dana AI yang ditahan", "1.200.000");
  await expectBudget(page, "Saran transfer ke tabungan", "Rp0");
  await expect(page.getByRole("link", { name: /^Transfer BCA/ })).toHaveCount(0);
  const balances = await asOwner(clients.runtime, user.id, (tx, p) => accountBalances(tx, p.ownerId));
  expect(balances.accounts.find((a) => a.id === fixture.owner.accountIds.monthly)).toMatchObject({ personal: "1200000", external: "431999.93" });
});

test("advice and the transfer form remain available after all historical targets are fulfilled", async ({ page }) => {
  await asOwner(clients.runtime, user.id, async (tx, p) => {
    await updateSettings(tx, p.ownerId, { aiBudget: { accountId: fixture.owner.accountIds.monthly, amount: "700000" } });
    const route = { sourceAccountId: fixture.owner.accountIds.monthly, destinationAccountId: fixture.owner.accountIds.reserve };
    await recordTransfer(tx, p.ownerId, { ...route, amount: "1000000", externalComponents: [], businessDate: businessDateOf(new Date()) }, new Date());
    // Restore both real reserves after fulfilling the historical target with a larger manual transfer.
    await recordOtherEvent(tx, p.ownerId, { direction: "INCOME", accountId: route.sourceAccountId, amount: "700000", businessDate: businessDateOf(new Date()) }, new Date());
    await recordOtherEvent(tx, p.ownerId, { direction: "INCOME", accountId: route.sourceAccountId, amount: "123456.78", businessDate: businessDateOf(new Date()) }, new Date());
  });
  await signIn(page);
  await expectBudget(page, "Saran transfer ke tabungan", "123.456,78");
  await budgetCard(page).getByRole("link", { name: "Catat transfer", exact: true }).click();
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("123.456,78");
  await expectBudget(page, "Saran transfer ke tabungan", "123.456,78");
  const bounds = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(bounds.scroll).toBeLessThanOrEqual(bounds.width);
});
