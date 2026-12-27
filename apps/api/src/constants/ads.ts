import { AdCategory, InventoryPlatform } from '@prisma/client';

export const WEB_CATEGORIES: AdCategory[] = [
    AdCategory.GENERAL,
    AdCategory.TECH,
    AdCategory.FINANCE,
    AdCategory.GAMING,
    AdCategory.NEWS,
    AdCategory.EDUCATION,
    AdCategory.ENTERTAINMENT,
    AdCategory.LIFESTYLE,
    AdCategory.HEALTH,
    AdCategory.TRAVEL,
    AdCategory.SPORTS,
    AdCategory.AUTOMOTIVE,
    AdCategory.ECOMMERCE,
    AdCategory.FOOD,
    AdCategory.REAL_ESTATE,
    AdCategory.JOBS,
    AdCategory.SOCIAL,
    AdCategory.OTT,
    AdCategory.MUSIC,
    AdCategory.UTILITY,
    AdCategory.PRODUCTIVITY,
    AdCategory.FITNESS,
    AdCategory.SHOPPING,
    AdCategory.SAAS,
];

export const APP_CATEGORIES: AdCategory[] = [
    AdCategory.GENERAL,
    AdCategory.TECH,
    AdCategory.FINANCE,
    AdCategory.GAMING,
    AdCategory.NEWS,
    AdCategory.EDUCATION,
    AdCategory.ENTERTAINMENT,
    AdCategory.LIFESTYLE,
    AdCategory.HEALTH,
    AdCategory.TRAVEL,
    AdCategory.SPORTS,
    AdCategory.AUTOMOTIVE,
    AdCategory.ECOMMERCE,
    AdCategory.FOOD,
    AdCategory.REAL_ESTATE,
    AdCategory.JOBS,
    AdCategory.SOCIAL,
    AdCategory.OTT,
    AdCategory.MUSIC,
    AdCategory.UTILITY,
    AdCategory.PRODUCTIVITY,
    AdCategory.FITNESS,
    AdCategory.SHOPPING,
    AdCategory.SAAS,
];

export const INVENTORY_PLATFORMS: InventoryPlatform[] = [
    InventoryPlatform.WEB,
    InventoryPlatform.APP,
];

export const ALL_AD_CATEGORIES: AdCategory[] = Array.from(
    new Set([...WEB_CATEGORIES, ...APP_CATEGORIES])
);

export function categoriesForPlatform(platform: InventoryPlatform): AdCategory[] {
    return platform === InventoryPlatform.APP ? APP_CATEGORIES : WEB_CATEGORIES;
}

export function isCategoryAllowedForPlatform(
    category: AdCategory,
    platform: InventoryPlatform
): boolean {
    return categoriesForPlatform(platform).includes(category);
}
