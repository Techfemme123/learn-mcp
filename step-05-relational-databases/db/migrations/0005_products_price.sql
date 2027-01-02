-- Migration 0005: today's catalog price on each product.
--
-- Two prices that look alike but are different facts:
--   products.price          what one unit costs today. It changes when the catalog changes.
--   order_items.unit_price  what one unit cost on the day of that sale. It never changes.
-- So order_items.unit_price stays exactly as it is, and old orders keep their old totals.

-- Empty (NULL) for now, because the products already in the table have no price yet.
ALTER TABLE products
  ADD COLUMN price numeric(12, 2) CHECK (price >= 0);  -- Pakistani rupees

-- One row per sold product, from its latest sale date only. rank() gives 1 to every sale on
-- that date, so two orders on the same day are both kept and can be compared.
CREATE TEMPORARY TABLE latest_sale_prices ON COMMIT DROP AS
SELECT org_id, product_id, min(unit_price) AS price, count(DISTINCT unit_price) AS different_prices
FROM (
  SELECT i.org_id, i.product_id, i.unit_price,
         rank() OVER (PARTITION BY i.org_id, i.product_id ORDER BY o.order_date DESC) AS date_rank
  FROM order_items AS i
  JOIN orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
) AS sales
WHERE date_rank = 1
GROUP BY org_id, product_id;

-- Stop, and undo the whole migration, rather than guess a price.
DO $$
DECLARE
  problems text;
BEGIN
  SELECT string_agg(
           format('%s / %s (%s)', p.org_id, p.name,
                  CASE WHEN l.product_id IS NULL THEN 'no sales' ELSE 'different prices on its latest date' END),
           ', ' ORDER BY p.org_id, p.name)
  INTO problems
  FROM products AS p
  LEFT JOIN latest_sale_prices AS l ON l.org_id = p.org_id AND l.product_id = p.product_id
  WHERE l.product_id IS NULL OR l.different_prices > 1;

  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'These products need a price chosen by a person: %', problems;
  END IF;
END
$$;

-- The check above passed, so each product has exactly one latest price to copy.
UPDATE products AS p
SET price = l.price
FROM latest_sale_prices AS l
WHERE l.org_id = p.org_id AND l.product_id = p.product_id;

-- Every product has a price now, so from here on the database can insist on one.
ALTER TABLE products
  ALTER COLUMN price SET NOT NULL;

-- Saved in the database itself, so anyone reading the schema sees the difference.
COMMENT ON COLUMN products.price IS
  'Today''s catalog price for one unit, in Pakistani rupees. It can change. The price a customer paid is order_items.unit_price, which is fixed on the day of the sale.';
