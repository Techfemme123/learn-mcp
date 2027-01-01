-- Migration 0002: first normal form (1NF). One value in each cell, one product in each row.
-- staging.flat_sales stays as it arrived, so the messy and the clean design can be compared.

-- Customer and product details still repeat here. That is not a 1NF problem.
CREATE TABLE staging.sales_1nf (
  order_no         text NOT NULL,
  order_date       date NOT NULL,
  customer_name    text NOT NULL,
  customer_email   text NOT NULL,
  customer_city    text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  -- Real numbers now, because a cell can no longer hold a list such as '600.00; 350.00'.
  unit_price       numeric(12, 2) NOT NULL CHECK (unit_price >= 0),  -- Pakistani rupees
  quantity         integer NOT NULL CHECK (quantity > 0),
  -- The old row number can't identify a line any more: one old row can become several.
  PRIMARY KEY (order_no, product_name)
);

-- unnest() walks the four lists side by side: first with first, second with second.
-- If one list were shorter, the gap would be NULL, and NOT NULL would stop the migration.
INSERT INTO staging.sales_1nf
  (order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
SELECT
  f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
  line.product_name, line.product_category, line.unit_price::numeric(12, 2), line.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '; '),
  string_to_array(f.product_category, '; '),
  string_to_array(f.unit_price, '; '),
  string_to_array(f.quantity, '; ')
) AS line (product_name, product_category, unit_price, quantity);
