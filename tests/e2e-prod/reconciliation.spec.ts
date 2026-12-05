// Same-day reconciliation must clear prefetched banners without confirming twice.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { jakartaInputValue } from "@/lib/format";

Object.assign(process.env, Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])));
const { asOwner, closeClients, createAuthUser, resetWithConfirmedFixture, testClients } = await import("../helpers/owner");
const { confirmBalance } = await import("@/server/application/reconciliation");
const clients = testClients();
let user: Awaited<ReturnType<typeof createAuthUser>>;
let accountId: string;

test.beforeAll(async () => { user = await createAuthUser(clients.authAdmin, "e2e-reconciliation"); });
test.beforeEach(async () => {
  const owner = await resetWithConfirmedFixture(clients, user.id, "2026-06-15T10:00:00+07:00");
  accountId = owner.accountIds.monthly;
  // The prior observation must precede the new form's minute-precision timestamp.
  await asOwner(clients.runtime, user.id, (tx, p) => confirmBalance(tx, p.ownerId, {
    accountId, physicalBalance: "831999.93", asOf: new Date(Date.now() - 300_000).toISOString(),
  }, new Date()));
});
test.afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await expect(page.getByText("Personal cash tercatat", { exact: true })).toBeVisible();
}

test("a missing income clears the discrepancy and cached home banner in one reconciliation", async ({ page }) => {
  await login(page);
  await page.goto(`/akun/${accountId}`);
  await page.getByText("Konfirmasi saldo baru", { exact: true }).click();
  await page.getByLabel("Saldo sesuai aplikasi", { exact: true }).fill("832.027,93");
  await page.getByRole("button", { name: "Konfirmasi saldo", exact: true }).click();
  await expect(page.getByText("Saldo berhasil dikonfirmasi.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Saldo sesuai aplikasi", { exact: true })).toHaveValue("");
  await expect(page.getByText("Selesaikan selisih", { exact: true })).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Navigasi utama" });
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(page.getByText("Ada selisih saldo", { exact: true })).toBeVisible();
  await nav.getByRole("link", { name: "Akun", exact: true }).click();
  await page.locator(`a[href="/akun/${accountId}"]`).first().click();
  await expect(page.getByText("Selesaikan selisih", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Nominal", { exact: true }).first()).toHaveValue("28");
  await page.getByRole("button", { name: "Catat income", exact: true }).click();
  await expect(page.getByText("Income berhasil dicatat.", { exact: true })).toBeVisible();
  await expect(page.getByText("Cocok", { exact: true })).toBeVisible();
  await expect(page.getByText("Selesaikan selisih", { exact: true })).toHaveCount(0);
  await nav.getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(page.getByText("Personal cash tercatat", { exact: true })).toBeVisible();
  await expect(page.getByText("Ada selisih saldo", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Personal cash tercatat", { exact: true })).toBeVisible();
  await expect(page.getByText("Ada selisih saldo", { exact: true })).toHaveCount(0);
  const [counts] = await clients.admin`select
    (select count(*)::int from fintrack.balance_confirmation where source = 'MANUAL') as confirmations,
    (select count(*)::int from fintrack.ledger_entry where event_class = 'OTHER_INCOME') as incomes,
    (select count(*)::int from fintrack.ledger_entry where kind = 'BALANCE_ADJUSTMENT') as adjustments`;
  expect(counts).toEqual({ confirmations: 2, incomes: 1, adjustments: 0 });
});

test("a future observation shows the server's validation message without saving a confirmation", async ({ page }) => {
  await login(page);
  await page.goto(`/akun/${accountId}`);
  await page.getByText("Konfirmasi saldo baru", { exact: true }).click();
  await page.getByLabel("Saldo sesuai aplikasi", { exact: true }).fill("831.999,93");
  await page.getByLabel("Waktu saldo dilihat", { exact: true }).fill(jakartaInputValue(new Date(Date.now() + 86_400_000).toISOString()));
  await page.getByRole("button", { name: "Konfirmasi saldo", exact: true }).click();
  await expect(page.getByText("Waktu saldo tidak boleh di masa depan.", { exact: true })).toBeVisible();
  await expect(page.getByText("Saldo berhasil dikonfirmasi.", { exact: true })).toHaveCount(0);
  const [count] = await clients.admin`select count(*)::int as confirmations from fintrack.balance_confirmation where source = 'MANUAL'`;
  expect(count.confirmations).toBe(1);
});
