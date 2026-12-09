import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

Object.assign(process.env, Object.fromEntries(readFileSync(".env.local", "utf8").split("\n").filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])));
const { asOwner, closeClients, createAuthUser, resetWithConfirmedFixture, testClients } = await import("../helpers/owner");
const { accountSplitView, splitReserveAccount } = await import("@/server/application/account-split");
const { createTargetVersion, ensureTarget, listTargets } = await import("@/server/application/transfers");
const { recordOtherEvent } = await import("@/server/application/events");
const { addDays, businessDateOf } = await import("@/lib/business-time");
const clients = testClients();
let user: Awaited<ReturnType<typeof createAuthUser>>;
let targetId: string;

test.beforeAll(async () => {
  user = await createAuthUser(clients.authAdmin, "e2e-primary-route");
  const yesterday = addDays(businessDateOf(new Date()), -1);
  const owner = await resetWithConfirmedFixture(clients, user.id, `${yesterday}T20:00:00+07:00`);
  await asOwner(clients.runtime, user.id, async (tx, p) => {
    const view = await accountSplitView(tx, p.ownerId);
    const split = await splitReserveAccount(tx, p.ownerId, { primaryBalance: "0", version: view.version, externalComponents: [] }, new Date());
    targetId = await ensureTarget(tx, p.ownerId, { contextType: "DANA_SETTLEMENT", contextKey: randomUUID(), contextOrder: businessDateOf(new Date()) }, { sourceAccountId: owner.accountIds.daily, destinationAccountId: split.primaryAccountId });
    await createTargetVersion(tx, p.ownerId, targetId, { amount: 10000000n, basis: {}, isActionable: true });
    await recordOtherEvent(tx, p.ownerId, { direction: "INCOME", accountId: owner.accountIds.daily, amount: "100000", businessDate: businessDateOf(new Date()) }, new Date());
  });
});
test.afterAll(async () => {
  await clients.admin`truncate fintrack.app_owner cascade`;
  if (user) await clients.authAdmin.auth.admin.deleteUser(user.id);
  await closeClients(clients);
});

test("the suggested Utama transfer fulfills its target and clears the task from prefetched tabs", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await expect(page.getByRole("link", { name: /Transfer DANA → Jago — Utama/ })).toBeVisible();
  await page.getByRole("link", { name: /Transfer DANA → Jago — Utama/ }).click();
  await expect(page.getByLabel("Dari", { exact: true }).locator("option:checked")).toHaveText("DANA");
  await expect(page.getByLabel("Ke", { exact: true }).locator("option:checked")).toHaveText("Jago — Utama");
  await expect(page.getByLabel("Nominal transfer", { exact: true })).toHaveValue("100.000");
  await page.getByRole("button", { name: "Simpan transfer", exact: true }).click();
  // The new account's activation is today: confirm that this is a new transfer.
  await page.getByRole("button", { name: "Belum, catat sekarang", exact: true }).click();
  await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Navigasi utama" }).getByRole("link", { name: "Beranda", exact: true }).click();
  await expect(page.getByText("Personal cash tercatat", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Transfer DANA →/ })).toHaveCount(0);
  const targets = await asOwner(clients.runtime, user.id, (tx, p) => listTargets(tx, p.ownerId));
  expect(targets.find((t) => t.id === targetId)).toMatchObject({ linked: "100000", progress: "FULLY_TRANSFERRED" });
});
