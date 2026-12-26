import { expect, test } from "@playwright/test";

const shot = process.env.E2E_SHOTS;

test("demo user orders by chat and tracks the order", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (shot) await page.screenshot({ path: `${shot}/1-welcome.png` });
  await page.getByTestId("demo-0").click();
  await expect(page.getByText("I’m only looking at vegetarian food in Bengaluru, with no peanut")).toBeVisible();
  if (shot) await page.screenshot({ path: `${shot}/2-empty.png` });

  const box = page.getByLabel("Message Genie");
  await box.fill("masala dosa for two");
  await box.press("Enter");
  await expect(page.getByTestId("messages")).toContainText("Shall I place this order?");
  await expect(page.getByTestId("cart")).toContainText("Dosa");
  await expect(page.getByTestId("order-card")).toHaveCount(0); // nothing is ordered before the yes
  await page.getByTestId("trace").last().locator("summary").click();
  await expect(page.getByTestId("trace").last()).toContainText("add_to_cart");
  if (shot) await page.screenshot({ path: `${shot}/3-preview.png` });

  await page.getByRole("button", { name: "Yes, place it" }).click();
  await expect(page.getByTestId("order-card")).toBeVisible();
  await expect(page.getByTestId("cart-empty")).toBeVisible();
  if (!process.env.E2E_BASE_URL) {
    await expect(page.getByTestId("order-card")).toHaveAttribute("data-status", "DELIVERED", { timeout: 40_000 });
    await expect(page.getByTestId("messages").getByText("Delivered. Enjoy your meal!")).toBeVisible();
  }
  if (shot) await page.screenshot({ path: `${shot}/4-order.png` });

  await page.reload();
  await expect(page.getByTestId("order-card")).toBeVisible(); // the chat survives a reload
  await page.getByRole("button", { name: "Orders" }).click();
  await expect(page.getByRole("dialog")).toContainText("Dosa");
  expect(errors).toEqual([]);
});

test("works on a phone, with the cart in a sheet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTestId("demo-1").click();
  await page.getByLabel("Message Genie").fill("surprise me");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: /View cart/ }).click();
  await expect(page.getByRole("dialog").getByTestId("cart")).toBeVisible();
  if (shot) await page.screenshot({ path: `${shot}/5-phone.png` });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
