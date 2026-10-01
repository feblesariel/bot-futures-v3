const product = require('../../../shared/product.json');
const engineDisplayName = value => product.ENGINE_DISPLAY_NAMES[String(value)] || null;
module.exports = { ...product, engineDisplayName };
