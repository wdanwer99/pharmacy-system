'use strict';
// Sale prices from the purchase price plus a profit percentage (markup).
// The admin sets one default percentage for all medicines (setting default_markup_percent, empty = off);
// a medicine can have its own percentage (medicines.markup_percent) or be priced by hand (medicines.price_manual).
// Whenever a medicine's purchase price changes, its sale prices are recalculated from it.

const ROUND_TO = 50;
const MAX_MARKUP = 1000;
const SETTING = 'default_markup_percent';

/**
 * cost + percent, rounded to the nearest 50. If rounding down would sell below cost
 * (a small percentage on a cheap item), it rounds up instead.
 */
function markupPrice(cost, percent) {
  const exact = cost * (1 + percent / 100);
  const nearest = Math.round(exact / ROUND_TO) * ROUND_TO;
  return nearest >= cost ? nearest : Math.ceil(cost / ROUND_TO) * ROUND_TO;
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
function autoPrices({ cost_price, pack_size }, percent) {
  if (percent == null || !(cost_price > 0)) return null;
  const n = pack_size > 1 ? pack_size : 1;
  return {
    sell_price: markupPrice(cost_price, percent),
    pack_price: n > 1 ? markupPrice(cost_price * n, percent) : 0,
  };
}

module.exports = { ROUND_TO, MAX_MARKUP, SETTING, markupPrice, defaultMarkup, effectiveMarkup, autoPrices };
