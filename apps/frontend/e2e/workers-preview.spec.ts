import { expect, test } from "@playwright/test";

// Run this suite against the Workers variant of the Astro build.
test.skip(process.env["PUBLIC_WORKERS"] !== "true", "Workers Wizard build");

test("guest demos use fixtures and signed-in previews resume on demand without a browser token", async ({
  page,
}) => {
  const key = "preview-test-key";
  let pending = true;
  await page.route("https://api.github.com/**", (route) => route.abort());
  await page.goto(".");
  await expect(page.locator("#svg-wrapper svg").first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "GitHub Private Access" }),
  ).toHaveAttribute("href", "/api/oauth/authorize?mode=private");
  await page.evaluate((key) => {
    localStorage.setItem("userId", JSON.stringify("octocat"));
    localStorage.setItem("userKey", JSON.stringify(key));
  }, key);
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const req = route.request();
      expect(req.headers()["x-user-key"]).toBe(key);
      expect(req.url()).not.toContain(key);
      if (req.url().includes("/user-access")) {
        await route.fulfill({ json: { privateAccess: true } });
        return;
      }
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"/>',
      });
    },
  );
  await page.route(/\/api\?/, async (route) => {
    expect(route.request().headers()["x-user-key"]).toBe(key);
    await route.fulfill({
      status: pending ? 202 : 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"><text>completed</text></svg>',
    });
  });
  await page.reload();
  const stats = page.getByRole("button", { name: /GitHub Stats Card/ });
  await expect(stats.getByRole("status")).toHaveText(/More data/);
  await stats.click();
  await expect(
    page.getByRole("button", { name: "Continue generating" }),
  ).toBeVisible();
  pending = false;
  await page.getByRole("button", { name: "Continue generating" }).click();
  await expect(page.getByText("completed", { exact: true })).toBeVisible();
});
