CREATE TABLE IF NOT EXISTS restaurants(id text PRIMARY KEY,name text NOT NULL,city text NOT NULL,cuisine text NOT NULL,lat float8 NOT NULL,lng float8 NOT NULL,rating float8 NOT NULL,open_hours text NOT NULL,is_open boolean NOT NULL,price_band int NOT NULL);
CREATE TABLE IF NOT EXISTS dishes(id text PRIMARY KEY,restaurant_id text NOT NULL REFERENCES restaurants(id),name text NOT NULL,veg_type text NOT NULL,jain_friendly boolean NOT NULL,spice_level int NOT NULL,allergens text[] NOT NULL,price int NOT NULL,prep_minutes int NOT NULL,rating float8 NOT NULL);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS users(id uuid PRIMARY KEY,email text UNIQUE,password_hash text,external_id text UNIQUE,profile jsonb NOT NULL,version int NOT NULL DEFAULT 0,limits jsonb NOT NULL DEFAULT '{}',dialog jsonb NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS tokens(digest text PRIMARY KEY,owner uuid NOT NULL REFERENCES users(id),expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS cart_lines(owner uuid NOT NULL REFERENCES users(id),dish_id text NOT NULL REFERENCES dishes(id),quantity int NOT NULL CHECK(quantity BETWEEN 1 AND 100),PRIMARY KEY(owner,dish_id));
CREATE TABLE IF NOT EXISTS previews(id uuid PRIMARY KEY,owner uuid NOT NULL REFERENCES users(id),version int NOT NULL,quote jsonb NOT NULL,expires_at timestamptz NOT NULL,approved boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS orders(id uuid PRIMARY KEY,owner uuid NOT NULL REFERENCES users(id),preview_id uuid UNIQUE NOT NULL REFERENCES previews(id),snapshot jsonb NOT NULL,status text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),due_at timestamptz);
CREATE TABLE IF NOT EXISTS order_events(order_id uuid REFERENCES orders(id),status text NOT NULL,at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(order_id,status));
CREATE INDEX IF NOT EXISTS orders_due ON orders(due_at);
CREATE INDEX IF NOT EXISTS orders_owner ON orders(owner,created_at);

ALTER TABLE users ADD COLUMN IF NOT EXISTS group_id uuid UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS group_expires timestamptz;
