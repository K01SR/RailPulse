import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const base = process.env.SENTINEL_URL ?? 'http://127.0.0.1:4173';
test('the playground presents authoritative evidence and records safe recovery', { timeout: 30000 }, async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.getByText('Telemetry and reconciliation healthy').waitFor();
    await page.getByLabel('Scenario').selectOption('missing-ticket');
    await page.getByRole('button', { name: 'Run booking', exact: true }).click();
    await page.getByRole('button', { name: 'Recover ticket' }).waitFor();
    await page.getByText('₹15.00 committed', { exact: true }).waitFor();
    assert.match(await page.locator('.evidence').innerText(), /HTTP response\s+200/);
    await page.getByRole('button', { name: 'Recover ticket' }).click();
    await page.getByText('recovery.completed', { exact: true }).waitFor();
    await page.getByText('Estimate trace retention', { exact: true }).click();
    await page.getByText('6,900 traces retained per day · 93.1% fewer traces', { exact: true }).waitFor();
    await page.setViewportSize({ width: 375, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
