-- Migration 0003: second normal form (2NF). Every column outside the key needs the whole key.
-- The key of staging.sales_1nf is (order_no, product_name). Columns that need only half of it
-- move to a table of their own. staging.sales_1nf stays, so the designs can be compared.

-- Facts that need only order_no: one row per order.
CREATE TABLE staging.orders_2nf (
  order_no       text PRIMARY KEY,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL
);

-- Facts that need only product_name: one row per product.
CREATE TABLE staging.products_2nf (
  product_name     text PRIMARY KEY,
  product_category text NOT NULL
);

-- Facts that need both: one row per product in an order.
CREATE TABLE staging.order_items_2nf (
  order_no     text NOT NULL REFERENCES staging.orders_2nf (order_no),
  product_name text NOT NULL REFERENCES staging.products_2nf (product_name),
  -- The price on the day of the sale, in Pakistani rupees. It stays here on purpose:
  -- a later price change must not rewrite old orders.
  unit_price   numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity     integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_no, product_name)
);

-- DISTINCT turns the repeated rows into one. If an order had two different cities, two rows
-- would be left, and the primary key would stop the migration instead of picking one.
INSERT INTO staging.orders_2nf (order_no, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf (product_name, product_category)
SELECT DISTINCT product_name, product_category
FROM staging.sales_1nf;

-- Last, because each line must point at an order and a product that already exist.
INSERT INTO staging.order_items_2nf (order_no, product_name, unit_price, quantity)
SELECT order_no, product_name, unit_price, quantity
FROM staging.sales_1nf;
