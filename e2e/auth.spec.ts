import { test, expect } from '@playwright/test';

// Runs without a Supabase backend (CI uses placeholder credentials),
// so these cover the unauthenticated paths only.
test.describe('Authentication', () => {
  test('login page renders the sign-in form', async ({ page }) => {
    await page.goto('/login');

    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.locator('button[type="submit"]')).toHaveText(/sign in/i);
  });

  test('unauthenticated visit to a protected page redirects to login', async ({ page }) => {
    await page.goto('/dashboard');

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator('#email')).toBeVisible();
  });
});
