-- Sample "shop" schema for the Postgres source. Runs once on first container start.

CREATE TABLE public.customers (
  id          bigserial PRIMARY KEY,
  email       text        NOT NULL UNIQUE,
  full_name   text        NOT NULL,
  country     char(2)     NOT NULL DEFAULT 'US',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.products (
  id          bigserial PRIMARY KEY,
  sku         text           NOT NULL UNIQUE,
  name        text           NOT NULL,
  price       numeric(12, 2) NOT NULL,
  in_stock    boolean        NOT NULL DEFAULT true,
  attributes  jsonb,
  updated_at  timestamptz    NOT NULL DEFAULT now()
);

CREATE TABLE public.orders (
  id           bigserial PRIMARY KEY,
  customer_id  bigint         NOT NULL REFERENCES public.customers(id),
  product_id   bigint         NOT NULL REFERENCES public.products(id),
  quantity     integer        NOT NULL CHECK (quantity > 0),
  amount       numeric(12, 2) NOT NULL,
  status       text           NOT NULL DEFAULT 'new',
  ordered_on   date           NOT NULL DEFAULT current_date,
  created_at   timestamptz    NOT NULL DEFAULT now(),
  updated_at   timestamptz    NOT NULL DEFAULT now()
);

INSERT INTO public.customers (email, full_name, country)
SELECT 'customer' || g || '@example.com', 'Customer ' || g, (ARRAY['US','GB','DE','PK','IN'])[1 + g % 5]
FROM generate_series(1, 1000) AS g;

INSERT INTO public.products (sku, name, price, attributes)
SELECT 'SKU-' || lpad(g::text, 5, '0'), 'Product ' || g, round((5 + random() * 495)::numeric, 2),
       jsonb_build_object('color', (ARRAY['red','green','blue'])[1 + g % 3], 'weight_g', 100 + g)
FROM generate_series(1, 200) AS g;

INSERT INTO public.orders (customer_id, product_id, quantity, amount, status)
SELECT 1 + (g % 1000), 1 + (g % 200), 1 + (g % 5), round((10 + random() * 990)::numeric, 2),
       (ARRAY['new','paid','shipped','cancelled'])[1 + g % 4]
FROM generate_series(1, 5000) AS g;
