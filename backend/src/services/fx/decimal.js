const Decimal = require("decimal.js").clone({
  precision: 40,
  rounding: 4,
  toExpNeg: -40,
  toExpPos: 40,
});
const d = (value) => new Decimal(value ?? 0);
const str = (value) =>
  d(value).toDecimalPlaces(12, Decimal.ROUND_DOWN).toFixed();
const quantize = (value, step, up = false) =>
  d(step).gt(0)
    ? d(value).div(step)[up ? "ceil" : "floor"]().mul(step).toFixed()
    : str(value);
module.exports = { Decimal, d, str, quantize };
