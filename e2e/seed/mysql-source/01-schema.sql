-- Sample "shop" schema for the MySQL source (MySQL source lands on Day 3).
USE shop;

CREATE TABLE customers (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  email       VARCHAR(255) NOT NULL UNIQUE,
  full_name   VARCHAR(255) NOT NULL,
  country     CHAR(2)      NOT NULL DEFAULT 'US',
  created_at  DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at  DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
);

CREATE TABLE products (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  sku         VARCHAR(32)    NOT NULL UNIQUE,
  name        VARCHAR(255)   NOT NULL,
  price       DECIMAL(12, 2) NOT NULL,
  in_stock    BOOLEAN        NOT NULL DEFAULT TRUE,
  attributes  JSON,
  updated_at  DATETIME(6)    NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
);

CREATE TABLE orders (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  customer_id  BIGINT         NOT NULL,
  product_id   BIGINT         NOT NULL,
  quantity     INT            NOT NULL,
  amount       DECIMAL(12, 2) NOT NULL,
  status       VARCHAR(16)    NOT NULL DEFAULT 'new',
  ordered_on   DATE           NOT NULL,
  created_at   DATETIME(6)    NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at   DATETIME(6)    NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);

INSERT INTO customers (email, full_name, country)
WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 1000)
SELECT CONCAT('customer', n, '@example.com'), CONCAT('Customer ', n), ELT(1 + n % 5, 'US','GB','DE','PK','IN') FROM seq;

INSERT INTO products (sku, name, price, attributes)
WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 200)
SELECT CONCAT('SKU-', LPAD(n, 5, '0')), CONCAT('Product ', n), ROUND(5 + RAND() * 495, 2),
       JSON_OBJECT('color', ELT(1 + n % 3, 'red','green','blue'), 'weight_g', 100 + n) FROM seq;

SET SESSION cte_max_recursion_depth = 10000;
INSERT INTO orders (customer_id, product_id, quantity, amount, status, ordered_on)
WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 5000)
SELECT 1 + n % 1000, 1 + n % 200, 1 + n % 5, ROUND(10 + RAND() * 990, 2),
       ELT(1 + n % 4, 'new','paid','shipped','cancelled'), CURRENT_DATE FROM seq;

-- Replication user (prerequisites). Dev-only password; real installs use the generated prerequisites SQL.
CREATE USER 'lb_replicator'@'%' IDENTIFIED BY 'replicator';
GRANT SELECT, RELOAD, SHOW DATABASES, REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO 'lb_replicator'@'%';
