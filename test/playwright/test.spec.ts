import { test, expect } from '@playwright/test';

test.describe('Compodoc page', () => {
    test('should have a search bar, and handle results', async ({ page }) => {
        await page.goto('/?q=exampleInput');

        const searchResults = await page.locator('.search-results-item');
        const searchResultsCount = await searchResults.count();
        await expect(searchResultsCount).toEqual(1);
    });

    test('should have a search bar, and handle results empty', async ({ page }) => {
        await page.goto('/?q=waza');

        const searchResults = await page.locator('.search-results-item');
        const searchResultsCount = await searchResults.count();
        await expect(searchResultsCount).toEqual(0);
    });

    test('should support dark mode', async ({ page }) => {
        await page.goto('/?q=waza');

        const backgroundColor = await page.evaluate(() => {
            return window.getComputedStyle(document.body).backgroundColor;
        });

        await expect(backgroundColor).toEqual('rgb(33, 33, 33)');
    });

    test('should keep the active tab readable in dark mode with the material theme', async ({
        page
    }) => {
        await page.goto('/components/FooComponent.html');
        await page.addStyleTag({ url: '/styles/material.css' });

        const activeTab = page.locator('.nav-tabs .nav-link.active');
        const inactiveTab = page.locator('.nav-tabs .nav-link:not(.active)').first();

        // The light color shows that the dark rule of the theme is loaded
        await expect(inactiveTab).toHaveCSS('color', 'rgb(250, 250, 250)');
        await expect(activeTab).toHaveCSS('background-color', 'rgb(255, 255, 255)');
        await expect(activeTab).toHaveCSS('color', 'rgb(73, 80, 87)');
    });

    test('should open menu for specific page', async ({ page }) => {
        await page.goto('/modules.html');

        const menuModulesItem = await page.locator('.d-md-block.menu .menu-toggler').nth(0);
        await expect(menuModulesItem).toHaveClass(/linked/);
    });
});
