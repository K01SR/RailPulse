import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const base = process.env.SENTINEL_URL ?? 'http://127.0.0.1:4173';
test('guided booking recovery, free experiments, and telemetry controls', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  let interrupted = false;
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.locator('.impact').getByText('Telemetry and reconciliation healthy', { exact: true }).waitFor();
    const evidence = page.locator('.evidence');

    await page.getByRole('button', { name: 'Run baseline', exact: true }).click();
    await page.getByRole('button', { name: 'Run silent failure' }).waitFor();
    assert.match(await evidence.innerText(), /This booking needs no recovery/);
    assert.equal(await evidence.getByRole('button', { name: 'Recover ticket' }).count(), 0);
    await page.getByRole('button', { name: 'Run silent failure' }).click();
    await evidence.getByRole('button', { name: 'Recover ticket' }).waitFor();
    await evidence.getByText('₹15.00 committed', { exact: true }).waitFor();
    assert.match(await evidence.innerText(), /HTTP response\s+200/);
    assert.match(await evidence.innerText(), /ticket record is missing/);
    await evidence.getByRole('button', { name: 'Recover ticket' }).click();
    await page.getByText('Walkthrough complete', { exact: true }).waitFor();
    await evidence.getByText('Event history', { exact: false }).click();
    await evidence.getByText('recovery.completed', { exact: true }).waitFor();

    await page.getByRole('button', { name: 'Free experiment' }).click();
    await page.getByLabel('Scenario').selectOption('amount-mismatch');
    await page.getByRole('button', { name: 'Run booking', exact: true }).click();
    await evidence.getByText('Fare mismatch', { exact: true }).waitFor();
    await evidence.getByText(/Escalate this booking/).waitFor();
    assert.equal(await evidence.getByRole('button', { name: 'Recover ticket' }).count(), 0);

    await page.getByLabel('Find a booking').fill('no-matching-booking');
    await page.getByText('No recent bookings match this filter.', { exact: true }).waitFor();
    await page.getByLabel('Find a booking').fill('');
    await page.getByLabel('Unresolved only').check();
    await page.locator('.ledger').getByText('Fare mismatch', { exact: true }).first().waitFor();

    await page.getByText('Telemetry controls', { exact: false }).click();
    await page.getByRole('button', { name: 'Interrupt telemetry', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Confirm interruption' }).count(), 0);
    await page.getByRole('button', { name: 'Interrupt telemetry', exact: true }).click();
    interrupted = true;
    await page.getByRole('button', { name: 'Confirm interruption' }).click();
    await page.getByRole('button', { name: 'Restore telemetry' }).click();
    await page.locator('.impact').getByText('Telemetry and reconciliation healthy', { exact: true }).waitFor();
    interrupted = false;

    await page.getByText('Estimate trace retention', { exact: true }).click();
    await page.getByText('6,900 traces retained per day · 93.1% fewer traces', { exact: true }).waitFor();
    for (const width of [1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'page overflows at ' + width);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (interrupted) await fetch(base + '/api/telemetry', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}',
    });
    await browser.close();
  }
});
