-- Migration 0004: third normal form (3NF), and the final sales tables.
-- In staging.orders_2nf the customer's name, email and city describe the customer, not the
-- order, so they move to customers. The staging tables stay, so the designs can be compared.
--
-- Every row belongs to a company. org_id is the company ID from sign-in (Better Auth, in D1).
-- It can't be a foreign key, because the companies are in another database.
-- org_id is in every key, so a row can never point at another company's row.

CREATE TABLE customers (
  org_id      text NOT NULL CHECK (org_id <> ''),
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (trim(name) <> ''),
  email       text NOT NULL CHECK (email LIKE '%_@_%'),
  city        text NOT NULL CHECK (trim(city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)  -- two companies may share a customer, but one company lists it once
);

CREATE TABLE categories (
  org_id      text NOT NULL CHECK (org_id <> ''),
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (trim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text NOT NULL CHECK (org_id <> ''),
  product_id  bigint GENERATED ALWAYS AS IDENTITY,
  category_id bigint NOT NULL,
  name        text NOT NULL CHECK (trim(name) <> ''),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      text NOT NULL CHECK (org_id <> ''),
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  order_no    text NOT NULL CHECK (trim(order_no) <> ''),  -- the number people use, such as SO-1022
  customer_id bigint NOT NULL,
  order_date  date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text NOT NULL CHECK (org_id <> ''),
  order_id   bigint NOT NULL,
  product_id bigint NOT NULL,
  -- The price on the day of the sale, in Pakistani rupees. It stays here on purpose:
  -- a later price change must not rewrite old orders.
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity   integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Load the sample sales into a made-up company, org_demo.

-- DISTINCT ON keeps the first row for each email. Newest order first, so that row has the
-- city from the customer's latest order. (order_no settles two orders on the same day.)
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (customer_email) 'org_demo', customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY customer_email, order_date DESC, order_no DESC;

INSERT INTO categories (org_id, name)
SELECT DISTINCT 'org_demo', product_category
FROM staging.products_2nf;

-- From here on, the joins swap each name, email or order number for its new ID.
INSERT INTO products (org_id, category_id, name)
SELECT c.org_id, c.category_id, p.product_name
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = 'org_demo' AND c.name = p.product_category;

INSERT INTO orders (org_id, order_no, customer_id, order_date)
SELECT c.org_id, o.order_no, c.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS c ON c.org_id = 'org_demo' AND c.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, product_id, unit_price, quantity)
SELECT o.org_id, o.order_id, p.product_id, i.unit_price, i.quantity
FROM staging.order_items_2nf AS i
JOIN orders AS o ON o.org_id = 'org_demo' AND o.order_no = i.order_no
JOIN products AS p ON p.org_id = o.org_id AND p.name = i.product_name;
