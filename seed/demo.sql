-- Synthetic demo data: one demo seller and two users. No links yet: the owner adds sample links from the app in demo
-- mode (links carry signed ids that only the Worker can make). PINs are not stored here. In demo mode the Worker
-- accepts the published demo PINs (worker/demo.ts) on first sign-in and stores a salted, peppered hash.
INSERT OR IGNORE INTO sellers (id, display_name, max_link_kes, created_at)
VALUES ('seller_demo', 'Zuri Leather (demo)', 50000, 1795000000000);

INSERT OR IGNORE INTO users (id, seller_id, name, role, created_at)
VALUES ('usr_owner', 'seller_demo', 'Wanjiru', 'owner', 1795000000000);

INSERT OR IGNORE INTO users (id, seller_id, name, role, created_at)
VALUES ('usr_assistant', 'seller_demo', 'Kamau', 'assistant', 1795000000000);
