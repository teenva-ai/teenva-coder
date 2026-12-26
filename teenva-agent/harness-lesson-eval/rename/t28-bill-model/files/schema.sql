CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER, number TEXT);
CREATE TABLE invoicelines (id INTEGER PRIMARY KEY, invoice_id INTEGER, amount INTEGER);
