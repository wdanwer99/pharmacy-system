'use strict';
// How sales and returns are counted in reports.
//
// A sale counts on the day it was made, at its full value (total + returned_total: total is what is left after
// returns). Items given back later (sale_returns) are taken off on the day of the return, so a day that is
// already closed does not change. Invoices returned whole before item returns existed (status 'returned' and
// no sale_returns rows) count nowhere, as before.

/** SQL: the sale (alias `s`) counts in sales figures. */
const COUNTED = (s = 's') =>
  `(${s}.status = 'completed' OR EXISTS (SELECT 1 FROM sale_returns rx WHERE rx.sale_id = ${s}.id))`;

/**
 * SQL subquery of sales and returns between :from and :to, one row each, with the same columns so they can be
 * summed and grouped together: day, user_id (seller), payment_method, count (1 for an invoice still standing),
 * gross (before discount), discount, revenue, cost, unpaid. Returns have negative revenue and cost.
 */
const LEDGER = `(
  SELECT date(s.created_at) AS day, s.user_id, s.payment_method, (s.status = 'completed') AS count,
    s.subtotal AS gross, s.discount, s.total + s.returned_total AS revenue, s.cost_total + s.returned_cost AS cost,
    CASE WHEN s.status = 'completed' THEN s.total - s.paid ELSE 0 END AS unpaid
  FROM sales s WHERE ${COUNTED('s')} AND date(s.created_at) BETWEEN :from AND :to
  UNION ALL
  SELECT date(r.created_at), s.user_id, s.payment_method, 0, 0, 0, -r.amount, -r.cost, 0
  FROM sale_returns r JOIN sales s ON s.id = r.sale_id WHERE date(r.created_at) BETWEEN :from AND :to
)`;

/** SQL subquery of sold and returned medicine lines between :from and :to: medicine_id, quantity, revenue, cost. */
const ITEM_LEDGER = `(
  SELECT si.medicine_id, si.quantity, si.line_total AS revenue, si.cost_total AS cost
  FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${COUNTED('s')} AND date(s.created_at) BETWEEN :from AND :to
  UNION ALL
  SELECT ri.medicine_id, -ri.quantity, -(si.line_total * ri.quantity / si.quantity), -ri.cost
  FROM sale_return_items ri JOIN sale_returns r ON r.id = ri.return_id JOIN sale_items si ON si.id = ri.sale_item_id
  WHERE date(r.created_at) BETWEEN :from AND :to
)`;

/** Sales figures for a period: count, gross, discount, revenue, cost, profit, unpaid. */
function periodSales(db, from, to) {
  return db
    .prepare(
      `SELECT COALESCE(SUM(count),0) AS count, COALESCE(SUM(gross),0) AS gross, COALESCE(SUM(discount),0) AS discount,
         COALESCE(SUM(revenue),0) AS revenue, COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(revenue - cost),0) AS profit,
         COALESCE(SUM(unpaid),0) AS unpaid
       FROM ${LEDGER}`
    )
    .get({ from, to });
}

/** Returns made in a period: count (return operations) and total (money value). Includes old whole-invoice returns. */
function periodReturns(db, from, to) {
  return db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total FROM (
         SELECT amount FROM sale_returns WHERE date(created_at) BETWEEN :from AND :to
         UNION ALL
         SELECT s.total FROM sales s WHERE s.status = 'returned' AND date(s.returned_at) BETWEEN :from AND :to
           AND NOT EXISTS (SELECT 1 FROM sale_returns rx WHERE rx.sale_id = s.id)
       )`
    )
    .get({ from, to });
}

module.exports = { COUNTED, LEDGER, ITEM_LEDGER, periodSales, periodReturns };
