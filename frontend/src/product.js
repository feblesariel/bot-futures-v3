import product from '../../shared/product.json';
export const PRODUCT_DISPLAY_NAME = product.PRODUCT_DISPLAY_NAME;
export function engineDisplayName(value) { return product.ENGINE_DISPLAY_NAMES[String(value)] || 'Motor no disponible'; }
