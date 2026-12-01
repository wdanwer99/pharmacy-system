'use strict';
// Sale prices from the purchase price plus a profit percentage (markup), and the rounding of every sale price.
// The admin sets one default percentage for all medicines (setting default_markup_percent, empty = off);
// a medicine can have its own percentage (medicines.markup_percent) or be priced by hand (medicines.price_manual).
// Whenever a medicine's purchase price changes, its sale prices are recalculated from it.

// Every sale price (box or strip, calculated or typed) is rounded UP to the next step: 1,200 -> 2,000.
// The step is the setting price_round_to (default 1,000; empty or 0 = no rounding).
const ROUND_TO = 1000;
const STEP_SETTING = 'price_round_to';
const MAX_MARKUP = 1000;
const SETTING = 'default_markup_percent';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * A sale price rounded up to the next `step` (0 = no price stays 0; step 0 = only to 2 decimals).
 * Keep in sync with roundPrice in public/js/core.js.
 */
function roundPrice(price, step = ROUND_TO) {
  const p = round2(price); // 2000.0000001 is 2000, not 3000
  return p > 0 && step > 0 ? Math.ceil(p / step) * step : p;
}

/** The rounding step from the settings (0 = off). */
function priceStep(db) {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').get(STEP_SETTING)?.value;
  const n = Number(value);
  return value == null || String(value).trim() === '' || !(n > 0) ? 0 : n;
}

/** cost + percent, rounded up to the next step (so never below cost). */
function markupPrice(cost, percent, step = ROUND_TO) {
  return roundPrice(cost * (1 + percent / 100), step);
}

/** The default percentage from the settings, or null when the admin has not set one. */
function defaultMarkup(db) {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING)?.value;
  return value == null || String(value).trim() === '' ? null : Number(value);
}

/** The percentage that prices this medicine, or null when its prices are set by hand. */
function effectiveMarkup(med, fallback) {
  if (med.price_manual) return null;
  return med.markup_percent ?? fallback;
}

/**
 * The sale prices of a medicine from its per-strip cost: { sell_price, pack_price }, or null when it has
 * no percentage or no purchase price yet. A medicine with boxes gets a box price and a strip price.
 */
function autoPrices({ cost_price, pack_size }, percent, step = ROUND_TO) {
  if (percent == null || !(cost_price > 0)) return null;
  const n = pack_size > 1 ? pack_size : 1;
  return {
    sell_price: markupPrice(cost_price, percent, step),
    pack_price: n > 1 ? markupPrice(cost_price * n, percent, step) : 0,
  };
}

module.exports = {
  ROUND_TO, STEP_SETTING, MAX_MARKUP, SETTING, roundPrice, priceStep, markupPrice, defaultMarkup, effectiveMarkup, autoPrices,
};
