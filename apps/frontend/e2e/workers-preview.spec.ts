import { expect, test } from "@playwright/test";

test.skip(process.env["PUBLIC_WORKERS"] !== "true", "Workers Wizard build");

test("signed-in themes reuse reduced account data and final copy waits for success", async ({
  page,
}) => {
  const key = "preview-test-key";
  let snapshots = 0;
  let finalStatus = 503;
  await page.route("https://api.github.com/**", (route) => route.abort());
  await page.route("**/api/oauth/availability", (route) =>
    route.fulfill({ json: { enabled: true } }),
  );
  await page.goto(".");
  await expect(page.locator("#svg-wrapper svg").first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "GitHub Private Access" }),
  ).toHaveAttribute("href", "/api/oauth/authorize?mode=private");
  await page.evaluate((value) => {
    localStorage.setItem("userId", JSON.stringify("octocat"));
    localStorage.setItem("userKey", JSON.stringify(value));
  }, key);
  await page.route("**/api/user-access", (route) =>
    route.fulfill({ json: { privateAccess: true } }),
  );
  await page.route(/\/api\/(gist|pin|top-langs|wakatime)\?/, (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.route(/\/api\?/, async (route) => {
    const headers = route.request().headers();
    expect(headers["x-user-key"]).toBe(key);
    expect(route.request().url()).not.toContain(key);
    if (headers["x-gse-preview"] === "data") {
      snapshots++;
      if (snapshots === 1) {
        return route.fulfill({ status: 202, body: "" });
      }
      return route.fulfill({
        json: {
          name: "Octocat",
          totalStars: 123,
          totalCommits: 200,
          totalIssues: 30,
          totalPRs: 40,
          contributedTo: 5,
          rank: { level: "B", percentile: 50 },
        },
      });
    }
    return route.fulfill({
      status: finalStatus,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"><text>completed</text></svg>',
    });
  });
  await page.reload();
  const stats = page.getByRole("button", { name: /GitHub Stats Card/ });
  await expect(stats.locator('[data-testid="stars"]')).toHaveText("123");
  await stats.click();
  await expect(page.locator('[data-testid="stars"]')).toHaveText("123");
  await page.getByRole("button", { name: "Select Theme" }).click();
  await expect
    .poll(() => page.locator("#svg-wrapper svg").count())
    .toBeGreaterThan(1);
  expect(snapshots).toBe(2);
  await page.getByRole("button", { name: "Display Card" }).click();
  const copy = page.getByRole("button", { name: "Copy URL" });
  await expect(copy).toBeDisabled();
  finalStatus = 200;
  await page.getByRole("button", { name: "Retry preview" }).click();
  await expect(page.getByText("completed", { exact: true })).toBeVisible();
  await expect(copy).toBeEnabled();
});

test("disabled OAuth and a failed callback leave the guest path available", async ({
  page,
}) => {
  await page.route("**/api/oauth/availability", (route) =>
    route.fulfill({ json: { enabled: false } }),
  );
  await page.route("**/api/authenticate", (route) =>
    route.fulfill({
      status: 400,
      body: "OAuth state expired. Start the login again.",
    }),
  );
  await page.goto("?code=expired&state=expired");
  await expect(
    page.getByRole("alert").filter({ hasText: "OAuth state expired" }),
  ).toBeVisible();
  await expect(
    page.getByText("GitHub sign-in is unavailable", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "GitHub Private Access" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Continue as Guest" }).click();
  await expect(
    page.getByRole("heading", { name: "Select a Card" }),
  ).toBeVisible();
});
